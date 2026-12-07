// Runs every migration against an in-process Postgres (PGlite) with minimal
// stand-ins for Supabase's auth/storage schemas, then exercises the RPCs and
// RLS as two different users. Usage: npm run test:sql
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema public, auth, storage to anon, authenticated;
  grant select, insert, delete on storage.objects to authenticated;
  -- Like Supabase: new tables in public are fully granted to the API roles;
  -- migrations then narrow that down with revoke / column grants
  alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
`);

process.on("uncaughtException", (e) => { console.error("FAIL:", e.message, e.where ?? ""); process.exit(1); });

for (const f of readdirSync('supabase/migrations').sort()) {
  await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  console.log('applied', f);
}

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';
await db.exec(`insert into auth.users (id) values ('${A}'), ('${B}'), ('${C}')`);

async function as(uid, sql, params = [], { anonymous = false } = {}) {
  const claims = JSON.stringify({ sub: uid, is_anonymous: anonymous });
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false); select set_config('request.jwt.claims', '${claims}', false);`);
  try {
    return (await db.query(sql, params)).rows;
  } finally {
    await db.exec('reset role');
  }
}
async function rejects(promise, pattern) {
  await assert.rejects(promise, (e) => pattern.test(e.message), `expected ${pattern}`);
}

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

// Profiles created by trigger
assert.equal((await db.query('select count(*)::int n from profiles')).rows[0].n, 3);
ok('profile row per auth user');

// Trip creation and invite
const [{ create_trip: trip }] = await as(A, `select create_trip('Thailand', 'Partner A', '2026-11-01', '2026-11-30', 'THB', 'Asia/Bangkok', 2000000, 50000)`);
const [{ create_invite: code }] = await as(A, `select create_invite($1)`, [trip]);
assert.match(code, /^[A-Z2-9]{8}$/);
const [{ create_invite: code2 }] = await as(A, `select create_invite($1)`, [trip]);
assert.equal(code, code2);
ok('create_trip + stable invite code');

assert.equal((await as(B, 'select * from trips')).length, 0);
ok('non-member cannot see trip');

await rejects(as(B, `select join_trip('NOPE1234', 'B')`), /invite_invalid/);
const [{ join_trip: joined }] = await as(B, `select join_trip($1, 'Partner B')`, [code.toLowerCase()]);
assert.equal(joined, trip);
await as(B, `select join_trip($1, 'Partner B')`, [code]); // idempotent for a member
await rejects(as(C, `select join_trip($1, 'C')`, [code]), /invite_used/);
ok('join_trip: case-insensitive, idempotent, single use');

assert.equal((await as(B, 'select * from trips')).length, 1);
assert.equal((await as(C, 'select * from trips')).length, 0);
assert.equal((await as(B, 'select * from budgets')).length, 2);
ok('RLS: members see trip and budgets, others do not');

const members = await as(A, 'select id, user_id from trip_members order by role desc');
const mA = members.find((m) => m.user_id === A).id;
const mB = members.find((m) => m.user_id === B).id;

await rejects(as(B, `update trip_members set role = 'owner' where user_id = $1`, [B]), /permission denied/);
await as(B, `update trip_members set display_name = 'B2' where user_id = $1`, [B]);
ok('members can rename themselves but not change role');

// 0021: each person sets their own card fee; nobody can set someone else's
await as(B, `update trip_members set card_fx_fee_pct = 1.5 where user_id = $1`, [B]);
await as(A, `update trip_members set card_fx_fee_pct = 9 where id = $1`, [mB]);
const [{ card_fx_fee_pct: feeB }] = await as(A, 'select card_fx_fee_pct from trip_members where id = $1', [mB]);
if (Number(feeB) !== 1.5) throw new Error(`member fee: expected 1.5, got ${feeB}`);
await rejects(as(B, `update trip_members set card_fx_fee_pct = 11 where user_id = $1`, [B]), /check/);
ok('each member sets only their own card fee (0-10%)');

const [{ id: catStreet }] = await db.query(`select id from expense_categories where key = 'street_food'`).then((r) => r.rows);

function expense(extra) {
  return JSON.stringify({
    trip_id: trip, paid_by_member_id: mA, amount_minor: 125000, currency: 'THB',
    fx_rate: '0.1', fx_is_manual: true, category_id: catStreet, description: 'Pad thai',
    split_type: 'equal', splits: [{ member_id: mA }, { member_id: mB }], ...extra,
  });
}

// 1,250.00 THB at 0.1 = 125.00 ILS, split 62.50 / 62.50
const [e1] = await as(B, `select * from save_expense($1::jsonb)`, [expense({})]);
assert.equal(Number(e1.amount_ils_minor), 12500);
assert.equal(e1.created_by, B);
assert.equal(e1.paid_by_member_id, mA);
let splits = await as(A, 'select member_id, share_ils_minor::int s from expense_splits where expense_id = $1 order by s desc', [e1.id]);
assert.deepEqual(splits.map((s) => s.s), [6250, 6250]);
ok('equal split, creator differs from payer, ILS computed server-side');

// Odd agora goes to the payer: 100.01 ILS
const [e2] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 10001, currency: 'ILS', fx_rate: '3.7', paid_by_member_id: mB })]);
assert.equal(e2.fx_rate, '1.000000000000');
splits = await as(A, 'select member_id, share_ils_minor::int s from expense_splits where expense_id = $1', [e2.id]);
assert.equal(splits.find((s) => s.member_id === mB).s, 5001);
assert.equal(splits.find((s) => s.member_id === mA).s, 5000);
ok('home currency forced to rate 1, leftover agora to payer');

// Zero-decimal currency: 250,000 VND at 0.000146 = 36.50 ILS
const [e3] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 250000, currency: 'VND', fx_rate: '0.000146', split_type: 'percent', splits: [{ member_id: mA, value: 70 }, { member_id: mB, value: 30 }] })]);
assert.equal(Number(e3.amount_ils_minor), 3650);
splits = await as(A, 'select member_id, share_ils_minor::int s, share_pct from expense_splits where expense_id = $1', [e3.id]);
assert.equal(splits.find((s) => s.member_id === mA).s, 2555);
assert.equal(splits.find((s) => s.member_id === mB).s, 1095);
ok('VND (0 decimals) + percent split');

await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ split_type: 'percent', splits: [{ member_id: mA, value: 70 }, { member_id: mB, value: 20 }] })]), /sum to 100/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ split_type: 'amount', splits: [{ member_id: mA, value: 100000 }, { member_id: mB, value: 20000 }] })]), /sum to the total/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ split_type: 'treat', splits: [{ member_id: mB }] })]), /treat belongs to payer/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: -5 })]), /invalid_amount/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ currency: 'XXX' })]), /invalid_currency/);
await rejects(as(C, `select * from save_expense($1::jsonb)`, [expense({})]), /forbidden/);
ok('server rejects bad splits, amounts, currencies, outsiders');

// Amount split: 1,000.00 THB at 0.1033 -> 103.30 ILS; 333.33 / 666.67 THB
const [e4] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 100000, fx_rate: '0.1033', split_type: 'amount', splits: [{ member_id: mA, value: 33333 }, { member_id: mB, value: 66667 }] })]);
splits = await as(A, 'select member_id, share_ils_minor::int s from expense_splits where expense_id = $1', [e4.id]);
assert.equal(splits.reduce((t, s) => t + s.s, 0), 10330);
ok('amount split shares sum exactly to total');

// Personal: A paid for B's item
const [e5] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 50000, split_type: 'personal', splits: [{ member_id: mB }] })]);
splits = await as(A, 'select member_id, share_ils_minor::int s from expense_splits where expense_id = $1', [e5.id]);
assert.deepEqual(splits.map((s) => [s.member_id, s.s]), [[mB, 5000]]);
ok('personal split assigns 100% to one member');

// Optimistic concurrency
await rejects(as(B, `select * from save_expense($1::jsonb, 99)`, [expense({ id: e1.id })]), /conflict/);
const [e1b] = await as(B, `select * from save_expense($1::jsonb, 1)`, [expense({ id: e1.id, amount_minor: 200000 })]);
assert.equal(e1b.version, 2);
assert.equal(Number(e1b.amount_ils_minor), 20000);
assert.equal(e1b.created_by, B);
await rejects(as(A, `select * from save_expense($1::jsonb, 1)`, [expense({ id: e1.id })]), /conflict/);
ok('edit bumps version, stale edit raises conflict');

// Historical rate is kept: nothing recalculates stored ILS amounts
await db.exec(`insert into exchange_rates (source, base, quote, rate_date, rate) values ('ecb','EUR','THB','2026-10-30', 36.5), ('ecb','EUR','ILS','2026-10-30', 3.65)`);
const [still] = await as(A, 'select amount_ils_minor::int a from expenses where id = $1', [e1.id]);
assert.equal(still.a, 20000);
ok('stored ILS amount unaffected by new rates');

const rates = await as(A, `select * from ils_rates('2026-11-01')`);
const thb = rates.find((r) => r.currency === 'THB');
assert.equal(thb.rate, '0.1000000000');
assert.equal(rates.find((r) => r.currency === 'EUR').rate, '3.6500000000');
assert.equal(rates.find((r) => r.currency === 'ILS').rate, '1');
ok('ils_rates derives cross rates from EUR snapshot');

// Second source fills currencies the ECB lacks; ECB wins where both exist
await db.exec(`insert into exchange_rates (source, base, quote, rate_date, rate) values
  ('market','EUR','ILS','2026-10-31', 3.5), ('market','EUR','VND','2026-10-31', 28000), ('market','EUR','THB','2026-10-31', 40)`);
const merged = await as(A, `select * from ils_rates('2026-11-01')`);
const vnd = merged.find((r) => r.currency === 'VND');
assert.equal(vnd.rate, '0.0001250000');
assert.equal(vnd.source, 'market');
assert.equal(String(vnd.rate_date.toISOString?.() ?? vnd.rate_date).slice(0, 10), '2026-10-31');
assert.equal(merged.find((r) => r.currency === 'THB').source, 'ecb');
assert.equal(merged.filter((r) => r.currency === 'THB').length, 1);
ok('ils_rates merges sources with per-currency date and source');

// Automatic rates must match what the server published
const auto = (extra) => expense({ fx_is_manual: false, fx_rate: '0.1000000000', fx_rate_date: '2026-10-30', fx_source: 'whatever', ...extra });
const [a1] = await as(A, `select * from save_expense($1::jsonb)`, [auto({})]);
assert.equal(a1.fx_source, 'ecb');
assert.equal(Number(a1.amount_ils_minor), 12500);
const [a2] = await as(A, `select * from save_expense($1::jsonb)`, [auto({ currency: 'VND', amount_minor: 100000, fx_rate: '0.000125', fx_rate_date: '2026-10-31' })]);
assert.equal(a2.fx_source, 'market');
await rejects(as(A, `select * from save_expense($1::jsonb)`, [auto({ fx_rate: '0.2' })]), /invalid_rate/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [auto({ fx_rate_date: null })]), /invalid_rate/);
const [m1] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ fx_rate: '0.2', fx_source: 'ecb' })]);
assert.equal(m1.fx_source, 'manual');
ok('server accepts only published automatic rates, flags manual ones');

// Newer rates later do not invalidate an old automatic expense on a plain edit
await db.exec(`insert into exchange_rates (source, base, quote, rate_date, rate) values ('ecb','EUR','THB','2026-10-29', 30), ('ecb','EUR','ILS','2026-10-29', 3.6)`);
const [a1b] = await as(B, `select * from save_expense($1::jsonb, 1)`, [auto({ id: a1.id, description: 'Renamed' })]);
assert.equal(a1b.description, 'Renamed');
assert.equal(Number(a1b.amount_ils_minor), 12500);
ok('editing an expense keeps its historical automatic rate valid');

// Delete
await rejects(as(A, 'select delete_expense($1, 1)', [e2.id + '']).then(() => as(A, 'select delete_expense($1, 1)', [e2.id])), /not_found/);
const live = await as(B, 'select count(*)::int n from expenses where deleted_at is null');
assert.equal(live[0].n, 7);
ok('soft delete with version check');

// Direct writes are blocked
await rejects(as(A, `update expenses set amount_ils_minor = 1 where id = $1`, [e1.id]), /permission denied/);
await rejects(as(A, `insert into expense_splits (expense_id, member_id, weight, share_ils_minor) values ($1, $2, 1, 1)`, [e1.id, mA]), /permission denied/);
ok('expenses/splits cannot be written directly');

// Custom categories
await as(B, `insert into expense_categories (trip_id, name, icon) values ($1, 'Massage', '💆')`, [trip]);
await rejects(as(C, `insert into expense_categories (trip_id, name) values ($1, 'X')`, [trip]), /row-level security/);
assert.equal((await as(A, 'select * from expense_categories')).length, 12);
assert.equal((await as(C, 'select * from expense_categories')).length, 11);
ok('custom categories scoped to trip');

// Storage policy
await as(A, `insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [`${trip}/r1.jpg`]);
await rejects(as(C, `insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [`${trip}/r2.jpg`]), /row-level security/);
assert.equal((await as(B, 'select * from storage.objects')).length, 1);
assert.equal((await as(C, 'select * from storage.objects')).length, 0);
ok('receipt storage scoped to trip members');

// Settle-up payment: B pays A in shekels; counts toward balances, not spending
const [pay] = await as(B, `select * from save_expense($1::jsonb)`, [JSON.stringify({
  trip_id: trip, kind: 'settlement', paid_by_member_id: mB, amount_minor: 4321, currency: 'ILS', fx_rate: '1',
  split_type: 'personal', splits: [{ member_id: mA }],
})]);
assert.equal(pay.kind, 'settlement');
assert.equal(pay.fx_source, 'par');
assert.equal(Number(pay.amount_ils_minor), 4321);
splits = await as(A, 'select member_id, share_ils_minor::int s from expense_splits where expense_id = $1', [pay.id]);
assert.deepEqual(splits.map((s) => [s.member_id, s.s]), [[mA, 4321]]);
ok('settle-up payment stored as a settlement owned by the receiver');

// Offline retries: the same client id never creates a second expense
const clientId = '99999999-9999-4999-8999-999999999999';
const before = (await as(A, 'select count(*)::int n from expenses'))[0].n;
const [o1] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ client_id: clientId, description: 'Offline' })]);
const [o2] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ client_id: clientId, description: 'Offline' })]);
assert.equal(o1.id, o2.id);
assert.equal(o1.client_id, clientId);
assert.equal((await as(A, 'select count(*)::int n from expenses'))[0].n, before + 1);
await rejects(as(C, `select * from save_expense($1::jsonb)`, [expense({ client_id: clientId })]), /forbidden/);
await rejects(as(A, 'select * from save_expense_core($1::jsonb, null)', [expense({})]), /permission denied/);
const [o3] = await as(A, `select * from save_expense($1::jsonb, $2)`, [expense({ id: o1.id, description: 'Edited' }), o1.version]);
assert.equal(o3.description, 'Edited');
ok('offline retries are idempotent; core function not callable directly');

// Signed-out visitors cannot call any RPC; internal helpers are not exposed
async function asAnon(sql) {
  await db.exec(`set role anon; select set_config('request.jwt.claim.sub', '', false);`);
  try {
    return (await db.query(sql)).rows;
  } finally {
    await db.exec('reset role');
  }
}
await rejects(asAnon(`select create_trip('x', 'x')`), /permission denied/);
await rejects(asAnon(`select * from save_expense('{}'::jsonb)`), /permission denied/);
await rejects(asAnon(`select * from ils_rates()`), /permission denied/);
await rejects(asAnon(`select is_trip_member('${trip}')`), /permission denied/);
await rejects(as(A, `select check_auto_rate('THB', 1, current_date)`), /permission denied/);
await rejects(as(A, `select allocate_minor(100, '[]'::jsonb)`), /permission denied/);
assert.ok((await as(A, `select * from ils_rates()`)).length > 0);
ok('anon cannot call RPCs; internal helpers are not exposed');

// MVP shared trip (retired for the app in 0010; the function itself is still
// checked, called as the database owner with a user's id)
async function asOwner(uid, sql) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false);`);
  return (await db.query(sql)).rows;
}
const [{ join_shared_trip: s1 }] = await asOwner(C, 'select join_shared_trip()');
const [{ join_shared_trip: s2 }] = await asOwner(A, 'select join_shared_trip()');
const [{ join_shared_trip: s3 }] = await asOwner(C, 'select join_shared_trip()');
assert.equal(s1, s2);
assert.equal(s1, s3);
const sharedMembers = await as(A, 'select display_name, role from trip_members where trip_id = $1 order by joined_at', [s1]);
assert.deepEqual(sharedMembers.map((m) => [m.display_name, m.role]), [['Traveler 1', 'owner'], ['Traveler 2', 'member']]);
assert.equal((await as(C, 'select * from trips where shared')).length, 1);
await rejects(asAnon('select join_shared_trip()'), /permission denied/);
ok('shared trip: created once, joined by every device, no duplicates');

// A session whose user was deleted gets a clear code instead of a FK error
const GONE = '44444444-4444-4444-4444-444444444444';
await rejects(asOwner(GONE, 'select join_shared_trip()'), /session_expired/);
ok('join_shared_trip reports session_expired for a deleted user');

// Error log: anyone can write, nobody can read through the API
await asAnon(`insert into client_errors (code, message, context) values ('unknown', 'boom', 'test')`);
await as(A, `insert into client_errors (code, message, context, details) values ('network', 'offline', 'home', '{"status": 0}')`);
await rejects(as(A, 'select * from client_errors'), /permission denied/);
await rejects(asAnon('select * from client_errors'), /permission denied/);
await rejects(as(A, `insert into client_errors (user_id, message) values ('${B}', 'spoof')`), /permission denied/);
const logged = (await db.query('select user_id, code from client_errors order by id')).rows;
assert.deepEqual(logged.map((r) => [r.user_id, r.code]), [[null, 'unknown'], [A, 'network']]);
ok('client_errors: write-only, user_id taken from the session');

// Category overrides: per-trip edits of built-ins, members only
const [{ id: catHotel }] = (await db.query(`select id from expense_categories where key = 'accommodation'`)).rows;
await as(A, `insert into category_overrides (trip_id, category_id, name, icon, color) values ($1, $2, 'מלונות', '🛏️', '#112233')`, [trip, catHotel]);
await as(B, `update category_overrides set hidden = true where trip_id = $1 and category_id = $2`, [trip, catHotel]);
const ov = await as(A, 'select name, icon, hidden from category_overrides where trip_id = $1', [trip]);
assert.deepEqual(ov.map((o) => [o.name, o.icon, o.hidden]), [['מלונות', '🛏️', true]]);
assert.equal((await as(C, 'select * from category_overrides')).length, 0);
await rejects(as(C, `insert into category_overrides (trip_id, category_id, name) values ($1, $2, 'x')`, [trip, catStreet]), /row-level security/);
const [{ id: customCat }] = await as(A, `select id from expense_categories where trip_id = $1 limit 1`, [trip]);
await rejects(as(A, `insert into category_overrides (trip_id, category_id, name) values ($1, $2, 'x')`, [trip, customCat]), /override_builtin_only/);
await rejects(as(A, `insert into category_overrides (trip_id, category_id, color) values ($1, $2, 'red')`, [trip, catStreet]), /check constraint/);
// The shared built-in row itself is untouched, and a custom category can be edited in place
assert.equal((await db.query(`select name from expense_categories where id = $1`, [catHotel])).rows[0].name, 'Accommodation');
await as(B, `update expense_categories set name = 'עיסוי', icon = '💆' where id = $1`, [customCat]);
assert.equal((await as(A, 'select name from expense_categories where id = $1', [customCat]))[0].name, 'עיסוי');
await rejects(as(A, `update expense_categories set name = 'hack' where id = $1`, [catHotel]).then((r) => { if ((r ?? []).length === 0) throw new Error('row-level security: no rows'); }), /row-level security|no rows/);
assert.equal((await db.query(`select name from expense_categories where id = $1`, [catHotel])).rows[0].name, 'Accommodation');
await as(A, `delete from category_overrides where trip_id = $1 and category_id = $2`, [trip, catHotel]);
assert.equal((await as(A, 'select * from category_overrides')).length, 0);
ok('category overrides: members edit built-ins per trip; shared rows unchanged');

// Private trips: nobody joins the old shared trip any more without a code
await rejects(as(C, 'select join_shared_trip()'), /permission denied/);
ok('join_shared_trip retired for the app');

// Account transfer: anonymous phone -> real account keeps memberships and authorship
const ANON = '55555555-5555-4555-8555-555555555555';
const REAL = '66666666-6666-4666-8666-666666666666';
await db.exec(`insert into auth.users (id) values ('${ANON}'), ('${REAL}')`);
const [{ create_trip: anonTrip }] = await as(ANON, `select create_trip('MVP trip', 'Noa')`, [], { anonymous: true });
const [{ id: anonMember }] = await as(ANON, 'select id from trip_members where trip_id = $1', [anonTrip], { anonymous: true });
await as(ANON, `select * from save_expense($1::jsonb)`, [JSON.stringify({ trip_id: anonTrip, paid_by_member_id: anonMember, amount_minor: 5000, currency: 'ILS', fx_rate: '1', split_type: 'equal', splits: [{ member_id: anonMember }] })], { anonymous: true });
await rejects(as(REAL, 'select start_account_transfer()'), /not_anonymous/);
const [{ start_account_transfer: token }] = await as(ANON, 'select start_account_transfer()', [], { anonymous: true });
await rejects(as(ANON, 'select finish_account_transfer($1)', [token], { anonymous: true }), /still_anonymous/);
await rejects(as(REAL, 'select finish_account_transfer($1)', ['00000000-0000-4000-8000-000000000000']), /transfer_invalid/);
const [{ finish_account_transfer: moved }] = await as(REAL, 'select finish_account_transfer($1)', [token]);
assert.equal(moved, 1);
assert.equal((await as(REAL, 'select * from trips where id = $1', [anonTrip])).length, 1);
assert.equal((await as(REAL, 'select count(*)::int n from expenses where trip_id = $1 and created_by = $2', [anonTrip, REAL]))[0].n, 1);
assert.equal((await as(ANON, 'select * from trips where id = $1', [anonTrip], { anonymous: true })).length, 0);
await rejects(as(REAL, 'select finish_account_transfer($1)', [token]), /transfer_invalid/);
await rejects(as(REAL, 'select * from account_transfers'), /permission denied/);
ok('account transfer: a one-time token moves an anonymous phone\'s trips to the real account');

// Trip isolation: a partner invited to one trip sees nothing of the owner's other trips
const [{ create_trip: ski }] = await as(A, `select create_trip('Ski', 'Partner A', null, null, 'GEL')`);
const [{ id: skiMember }] = await as(A, 'select id from trip_members where trip_id = $1', [ski]);
const skiExpense = (extra = {}) => JSON.stringify({ trip_id: ski, paid_by_member_id: skiMember, amount_minor: 9000, currency: 'GEL', fx_rate: '1.35', fx_is_manual: true, split_type: 'equal', splits: [{ member_id: skiMember }], ...extra });
await as(A, `select * from save_expense($1::jsonb)`, [skiExpense()]);
await as(A, `insert into budgets (trip_id, scope, amount_ils_minor) values ($1, 'total', 500000)`, [ski]);
await as(A, `select create_invite($1)`, [ski]);
for (const outsider of [B, C]) {
  for (const table of ['trips', 'trip_members', 'expenses', 'budgets', 'trip_invites', 'category_overrides', 'expense_categories']) {
    const col = table === 'trips' ? 'id' : 'trip_id';
    assert.equal((await as(outsider, `select * from ${table} where ${col} = $1`, [ski])).length, 0, `${table} leaked`);
  }
  assert.equal((await as(outsider, 'select s.* from expense_splits s join expenses e on e.id = s.expense_id where e.trip_id = $1', [ski])).length, 0);
  await rejects(as(outsider, `select create_invite($1)`, [ski]), /forbidden/);
  await rejects(as(outsider, `select * from save_expense($1::jsonb)`, [skiExpense({ amount_minor: 1 })]), /forbidden/);
  await as(outsider, `update trips set name = 'hacked' where id = $1`, [ski]).catch(() => {});
  await as(outsider, `delete from expenses where trip_id = $1`, [ski]).catch(() => {});
}
assert.equal((await as(A, 'select name from trips where id = $1', [ski]))[0].name, 'Ski');
assert.equal((await as(A, 'select count(*)::int n from expenses where trip_id = $1', [ski]))[0].n, 1);
// ...while B still sees the trip it was invited to
assert.equal((await as(B, 'select * from trips where id = $1', [trip])).length, 1);
ok('trip isolation: a partner sees only the trips they were invited to');

// User preferences: each user reads and writes only their own row
await as(A, `insert into user_preferences (home_layout) values ('{recent,hero}')`);
await as(A, `insert into user_preferences (home_layout) values ('{today}') on conflict (user_id) do update set home_layout = excluded.home_layout, updated_at = now()`);
assert.deepEqual((await as(A, 'select home_layout from user_preferences'))[0].home_layout, ['today']);
assert.equal((await as(B, 'select * from user_preferences')).length, 0);
await rejects(as(B, `insert into user_preferences (user_id, home_layout) values ($1, '{x}')`, [A]), /row-level security/);
await as(B, `update user_preferences set home_layout = '{hacked}' where user_id = $1`, [A]);
assert.deepEqual((await as(A, 'select home_layout from user_preferences'))[0].home_layout, ['today']);
ok('user preferences: private to each user, upsert keeps one row');

// Joint money: no payer. Counts in the split, refuses settlements and treats without a payer
const joint = (extra = {}) => JSON.stringify({ trip_id: trip, paid_by_member_id: null, amount_minor: 10001, currency: 'ILS', fx_rate: '1', split_type: 'equal', splits: [{ member_id: mA }, { member_id: mB }], ...extra });
const [j1] = await as(A, `select * from save_expense($1::jsonb)`, [joint()]);
assert.equal(j1.paid_by_member_id, null);
const jShares = await as(A, 'select member_id, share_ils_minor::int s from expense_splits where expense_id = $1 order by member_id', [j1.id]);
assert.equal(jShares.reduce((x, r) => x + r.s, 0), 10001);
assert.deepEqual(jShares.map((r) => r.s).sort(), [5000, 5001]);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [joint({ kind: 'settlement', split_type: 'personal', splits: [{ member_id: mB }] })]), /invalid_payer|expenses_settlement_has_payer/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [joint({ split_type: 'treat', splits: [{ member_id: mA }] })]), /treat belongs to payer/);
// An existing expense can move to joint money and back
const [j2] = await as(B, `select * from save_expense($1::jsonb, $2)`, [joint({ id: j1.id, paid_by_member_id: mB }), j1.version]);
assert.equal(j2.paid_by_member_id, mB);
const [j3] = await as(B, `select * from save_expense($1::jsonb, $2)`, [joint({ id: j1.id }), j2.version]);
assert.equal(j3.paid_by_member_id, null);
ok('joint money: expenses without a payer; settlements and treats still need one');

// Trip look: colour from the palette list, cover photo in the trip's own folder, members only
await as(A, `update trips set theme_color = 'green' where id = $1`, [trip]);
await rejects(as(A, `update trips set theme_color = 'neon' where id = $1`, [trip]), /check constraint/);
await rejects(as(A, `update trips set cover_path = $2 where id = $1`, [trip, `${ski}/cover.jpg`]), /check constraint/);
await as(A, `update trips set cover_path = $2 where id = $1`, [trip, `${trip}/cover-1.jpg`]);
assert.equal((await as(B, 'select theme_color, cover_path from trips where id = $1', [trip]))[0].theme_color, 'green');
await as(B, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [`${trip}/cover-2.jpg`]);
await rejects(as(C, `insert into storage.objects (bucket_id, name) values ('trip-covers', $1)`, [`${trip}/x.jpg`]), /row-level security/);
assert.equal((await as(C, `select * from storage.objects where bucket_id = 'trip-covers'`)).length, 0);
assert.equal((await as(A, `select * from storage.objects where bucket_id = 'trip-covers'`)).length, 1);
ok('trip look: palette colours only, covers stay in the trip folder and with its members');

// Removing a partner (0014): creator only, soft, history kept, can rejoin as the same member
await rejects(as(B, `select remove_trip_member($1)`, [mA]), /forbidden/);
await rejects(as(C, `select remove_trip_member($1)`, [mB]), /forbidden/);
await rejects(as(A, `select remove_trip_member($1)`, [mA]), /cannot_remove_owner/);
const bSplitsBefore = (await as(A, 'select count(*)::int n from expense_splits where member_id = $1', [mB]))[0].n;
await as(A, `select remove_trip_member($1)`, [mB]);
assert.equal((await as(B, 'select * from trips where id = $1', [trip])).length, 0);
assert.equal((await as(B, 'select * from expenses where trip_id = $1', [trip])).length, 0);
await rejects(as(B, `select * from save_expense($1::jsonb)`, [expense({})]), /forbidden/);
const [removedB] = await as(A, 'select removed_at from trip_members where id = $1', [mB]);
assert.ok(removedB.removed_at);
assert.equal((await as(A, 'select count(*)::int n from expense_splits where member_id = $1', [mB]))[0].n, bSplitsBefore);
ok('remove member: creator only, never the creator, removed partner locked out, history kept');

const [{ create_invite: reCode }] = await as(A, `select create_invite($1)`, [trip]);
await as(B, `select join_trip($1, 'Partner B again')`, [reCode]);
const bRows = await as(A, 'select id, removed_at from trip_members where trip_id = $1 and user_id = $2', [trip, B]);
assert.equal(bRows.length, 1);
assert.equal(bRows[0].id, mB);
assert.equal(bRows[0].removed_at, null);
assert.equal((await as(B, 'select * from trips where id = $1', [trip])).length, 1);
ok('removed partner rejoins with a new code as the same member');

// Feedback (0015): signed-in users can send, nobody can read it back or forge the sender
await as(A, `insert into app_feedback (trip_id, message, lang, app_version) values ($1, 'Missing: dark map', 'he', '1.0.0')`, [trip]);
await as(C, `insert into app_feedback (message) values ('From a user without trips')`);
await rejects(as(C, `insert into app_feedback (trip_id, message) values ($1, 'x')`, [trip]), /row-level security/);
await rejects(as(A, `insert into app_feedback (user_id, message) values ($1, 'x')`, [B]), /permission denied/);
await rejects(as(A, `insert into app_feedback (message) values ('   ')`), /check constraint/);
await rejects(as(A, 'select * from app_feedback'), /permission denied/);
const fb = (await db.query('select user_id, message from app_feedback order by id')).rows;
assert.equal(fb.length, 2);
assert.equal(fb[0].user_id, A);
assert.equal(fb[1].user_id, C);
ok('feedback: write-only, sender is always the caller, own trips only, notify trigger never blocks');

// Member photos (0016): own row only, path inside the trip's folder, bucket limited to the trip's members
await as(A, `update trip_members set photo_path = $2 where id = $1`, [mA, `${trip}/member-a.jpg`]);
await rejects(as(A, `update trip_members set photo_path = $2 where id = $1`, [mA, `other/member-a.jpg`]), /check constraint/);
const bPhoto = await as(A, `update trip_members set photo_path = $2 where id = $1 returning id`, [mB, `${trip}/hijack.jpg`]);
assert.equal(bPhoto.length, 0); // RLS: not your row, nothing updated
await as(B, `insert into storage.objects (bucket_id, name) values ('member-photos', $1)`, [`${trip}/member-b.jpg`]);
await rejects(as(C, `insert into storage.objects (bucket_id, name) values ('member-photos', $1)`, [`${trip}/x.jpg`]), /row-level security/);
assert.equal((await as(C, `select * from storage.objects where bucket_id = 'member-photos'`)).length, 0);
assert.equal((await as(A, `select * from storage.objects where bucket_id = 'member-photos'`)).length, 1);
ok('member photos: own row only, trip folder only, visible to the trip only');

// Category pictures, order and payment methods (0017)
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const [custom] = await as(A, `insert into expense_categories (trip_id, name, icon, image) values ($1, 'Diving', '🤿', $2) returning id, image`, [trip, tinyPng]);
assert.equal(custom.image, tinyPng);
await as(B, `insert into category_overrides (trip_id, category_id, image) values ($1, $2, $3)
  on conflict (trip_id, category_id) do update set image = excluded.image`, [trip, catStreet, tinyPng]);
await rejects(as(A, `update expense_categories set image = 'data:image/svg+xml;base64,PHN2Zz4=' where id = $1`, [custom.id]), /check constraint/);
await rejects(as(A, `update expense_categories set image = 'https://example.com/x.png' where id = $1`, [custom.id]), /check constraint/);
await rejects(as(A, `update expense_categories set image = $2 where id = $1`, [custom.id, 'data:image/png;base64,' + 'A'.repeat(160000)]), /check constraint/);
await as(B, `update trips set category_order = $2::uuid[] where id = $1`, [trip, [custom.id, catStreet]]);
assert.deepEqual((await as(A, 'select category_order from trips where id = $1', [trip]))[0].category_order, [custom.id, catStreet]);
assert.equal((await as(C, `update trips set category_order = '{}' where id = $1 returning id`, [trip])).length, 0);
await as(A, `update trips set payment_methods = '{PayPal,Revolut}' where id = $1`, [trip]);
await rejects(as(A, `update trips set payment_methods = $2::text[] where id = $1`, [trip, Array.from({ length: 21 }, (_, i) => `m${i}`)]), /check constraint/);
const [paidBit] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ payment_method: 'bit' })]);
assert.equal(paidBit.payment_method, 'bit');
const [paidPal] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ payment_method: 'PayPal' })]);
assert.equal(paidPal.payment_method, 'PayPal');
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ payment_method: 'x'.repeat(31) })]), /check constraint/);
ok('categories: pictures (small data URLs only), shared order; payment methods: bit and custom names');

// Feedback prompt (0017): once per account, nobody reads the table
assert.equal((await as(C, 'select claim_feedback_prompt() v'))[0].v, true);
assert.equal((await as(C, 'select claim_feedback_prompt() v'))[0].v, false);
assert.equal((await as(A, 'select claim_feedback_prompt() v'))[0].v, true);
await rejects(as(A, 'select * from feedback_prompts'), /permission denied/);
await rejects(as(A, `insert into feedback_prompts (user_id) values ($1)`, [B]), /permission denied/);
ok('feedback prompt: true once per account, then false; table not reachable');

// Deleting a trip (0018): creator only; everything in it goes too
const [{ create_trip: doomed }] = await as(B, `select create_trip('Short trip', 'B', null, null, 'EUR', 'Europe/Paris', null, null)`);
const [{ create_invite: doomedCode }] = await as(B, `select create_invite($1)`, [doomed]);
await as(A, `select join_trip($1, 'A')`, [doomedCode]);
const doomedMembers = await as(B, 'select id, user_id from trip_members where trip_id = $1', [doomed]);
const dB = doomedMembers.find((m) => m.user_id === B).id;
const dA = doomedMembers.find((m) => m.user_id === A).id;
await as(A, `select * from save_expense($1::jsonb)`, [
  JSON.stringify({ trip_id: doomed, paid_by_member_id: dA, amount_minor: 1000, currency: 'EUR', fx_rate: '4', fx_is_manual: true, category_id: catStreet, description: 'Croissant', split_type: 'equal', splits: [{ member_id: dA }, { member_id: dB }] }),
]);
await as(A, `insert into expense_categories (trip_id, name, icon) values ($1, 'Museums', '🏛️')`, [doomed]);
await as(A, `insert into app_feedback (trip_id, message) values ($1, 'nice')`, [doomed]);
await rejects(as(A, 'select delete_trip($1)', [doomed]), /not_trip_creator/); // a partner can't
await rejects(as(C, 'select delete_trip($1)', [doomed]), /not_found/); // an outsider learns nothing
await rejects(asAnon(`select delete_trip('${doomed}')`), /permission denied/);
assert.equal((await as(A, 'select count(*)::int n from expenses where trip_id = $1', [doomed]))[0].n, 1);
await as(B, 'select delete_trip($1)', [doomed]);
const left = (await db.query(
  `select (select count(*) from trips where id = $1) + (select count(*) from trip_members where trip_id = $1)
        + (select count(*) from expenses where trip_id = $1) + (select count(*) from trip_invites where trip_id = $1)
        + (select count(*) from expense_categories where trip_id = $1) + (select count(*) from budgets where trip_id = $1) as n`,
  [doomed],
)).rows[0].n;
assert.equal(Number(left), 0);
assert.equal((await db.query(`select count(*)::int n from app_feedback where message = 'nice' and trip_id is null`)).rows[0].n, 1);
assert.equal((await as(A, 'select count(*)::int n from trips where id = $1', [trip]))[0].n, 1); // other trips untouched
ok('delete_trip: creator only (partner refused, outsider sees nothing); trip and everything in it removed');

// Card fee and tax free (0019): the fee is part of the home amount; never on home-currency expenses
const [fe] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 100000, fx_rate: '0.1', fx_fee_pct: 2.5, tax_free: true, vat_country: 'th' })]);
assert.equal(Number(fe.amount_ils_minor), 10250); // 1,000 THB x 0.1 = 100 ILS, + 2.5% = 102.50
assert.equal(Number(fe.fx_fee_pct), 2.5);
assert.equal(fe.tax_free, true);
assert.equal(fe.vat_country, 'TH');
const feSum = (await as(A, 'select sum(share_ils_minor)::int n from expense_splits where expense_id = $1', [fe.id]))[0].n;
assert.equal(feSum, 10250);
const [feHome] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 10000, currency: 'ILS', fx_rate: '1', fx_fee_pct: 2.5 })]);
assert.equal(Number(feHome.amount_ils_minor), 10000);
assert.equal(Number(feHome.fx_fee_pct), 0);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ fx_fee_pct: 11 })]), /invalid_fee/);
await as(A, `update trips set card_fx_fee_pct = 2.5, countries = '{TH}' where id = $1`, [trip]);
await rejects(as(A, `update trips set card_fx_fee_pct = 20 where id = $1`, [trip]), /check constraint/);
ok('card fee: added to the home amount and the shares, not on home currency, max 10%; tax free + country saved');

// An older app version edits without the new fields: fee and tax free are kept
const [feOld] = await as(A, `select * from save_expense($1::jsonb, 1)`, [expense({ id: fe.id, amount_minor: 200000, fx_rate: '0.1' })]);
assert.equal(Number(feOld.amount_ils_minor), 20500);
assert.equal(feOld.tax_free, true);
assert.equal(feOld.vat_country, 'TH');
ok('card fee / tax free kept when an older app edits the expense');

// Private personal expenses (0020): a personal expense its owner paid for themself is theirs alone
const [mine] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ amount_minor: 30000, split_type: 'personal', splits: [{ member_id: mA }], description: 'Sunglasses' })]);
assert.equal((await as(A, 'select count(*)::int n from expenses where id = $1', [mine.id]))[0].n, 1);
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1', [mine.id]))[0].n, 0);
assert.equal((await as(B, 'select count(*)::int n from expense_splits where expense_id = $1', [mine.id]))[0].n, 0);
assert.equal((await as(A, 'select count(*)::int n from expense_splits where expense_id = $1', [mine.id]))[0].n, 1);
await rejects(as(B, `select * from save_expense($1::jsonb, 1)`, [expense({ id: mine.id, split_type: 'equal' })]), /not_found/);
await rejects(as(B, 'select delete_expense($1, 1)', [mine.id]), /not_found/);
// Paid by someone else for me: a debt, so both still see it
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1', [e5.id]))[0].n, 1);
// The owner can still edit it, and once shared it is visible again
const [mineShared] = await as(A, `select * from save_expense($1::jsonb, 1)`, [expense({ id: mine.id, amount_minor: 30000 })]);
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1', [mineShared.id]))[0].n, 1);
// Saved for B by A (personal, B paid): B sees it, A no longer does; the offline client id still works
const [forB] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ client_id: '88888888-8888-4888-8888-888888888888', paid_by_member_id: mB, split_type: 'personal', splits: [{ member_id: mB }] })]);
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1', [forB.id]))[0].n, 1);
assert.equal((await as(A, 'select count(*)::int n from expenses where id = $1', [forB.id]))[0].n, 0);
ok('private personal expenses: only the owner reads, edits or deletes them; debts and shared ones stay visible');

// ...and its receipt photo
await as(A, `insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [`${trip}/private.jpg`]);
await as(A, `select * from save_expense($1::jsonb)`, [expense({ split_type: 'personal', splits: [{ member_id: mA }], receipt_path: `${trip}/private.jpg` })]);
assert.equal((await as(A, `select count(*)::int n from storage.objects where name = $1`, [`${trip}/private.jpg`]))[0].n, 1);
assert.equal((await as(B, `select count(*)::int n from storage.objects where name = $1`, [`${trip}/private.jpg`]))[0].n, 0);
assert.equal((await as(B, `select count(*)::int n from storage.objects where name = $1`, [`${trip}/r1.jpg`]))[0].n, 1);
ok('private expense receipt: only the owner can read it');

// Smart import usage (0022): written only by the Edge Function; each person reads only their own
await db.exec(`insert into smart_import_usage (user_id) values ('${A}'), ('${A}'), ('${B}')`);
assert.equal((await as(A, 'select count(*)::int n from smart_import_usage'))[0].n, 2);
assert.equal((await as(B, 'select count(*)::int n from smart_import_usage'))[0].n, 1);
await rejects(as(A, `insert into smart_import_usage (user_id) values ('${A}')`), /permission denied/);
await rejects(as(A, `delete from smart_import_usage`), /permission denied/);
await rejects(asAnon('select * from smart_import_usage'), /permission denied/);
ok('smart import usage: own rows readable, never added or removed by the app');

// Recently deleted (0023): restore within 30 days; older ones are removed for good
const [rd] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ description: 'Restore me' })]);
await as(A, 'select delete_expense($1, 1)', [rd.id]);
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1 and deleted_at is not null', [rd.id]))[0].n, 1);
await as(B, 'select restore_expense($1)', [rd.id]);
const [rdBack] = await as(A, 'select deleted_at, version from expenses where id = $1', [rd.id]);
assert.equal(rdBack.deleted_at, null);
assert.equal(rdBack.version, 2);
await rejects(as(A, 'select restore_expense($1)', [rd.id]), /not_found/);
await rejects(as(C, 'select restore_expense($1)', [rd.id]), /not_found/);
// Someone else's private expense can't be restored by a partner
const [rdMine] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ split_type: 'personal', splits: [{ member_id: mA }] })]);
await as(A, 'select delete_expense($1, 1)', [rdMine.id]);
await rejects(as(B, 'select restore_expense($1)', [rdMine.id]), /not_found/);
// Over 30 days: can't be restored, and the next delete removes it
await db.query(`update expenses set deleted_at = now() - interval '31 days' where id = $1`, [rdMine.id]);
await rejects(as(A, 'select restore_expense($1)', [rdMine.id]), /not_found/);
await as(A, 'select delete_expense($1, 2)', [rd.id]);
assert.equal((await db.query('select count(*)::int n from expenses where id = $1', [rdMine.id])).rows[0].n, 0);
assert.equal((await db.query('select count(*)::int n from expense_splits where expense_id = $1', [rdMine.id])).rows[0].n, 0);
await rejects(as(A, 'select purge_deleted_expenses($1)', [trip]), /permission denied/);
ok('recently deleted: restore for 30 days (not someone else’s private one), then removed for good');

// Automatic ingestion (0024): Shortcut keys, settings, learned categories, pending items
const [{ create_ingestion_token: tok }] = await as(A, `select create_ingestion_token('iPhone')`);
assert.match(tok.token, /^st_[0-9a-f]{64}$/);
assert.equal((await as(A, 'select id, label, last_used_at from ingestion_tokens')).length, 1);
assert.equal((await as(B, 'select id from ingestion_tokens')).length, 0);
await rejects(as(A, 'select token_hash from ingestion_tokens'), /permission denied/);
await rejects(as(A, `insert into ingestion_tokens (user_id, token_hash, label) values ($1, repeat('a', 64), 'x')`, [A]), /permission denied/);
const hashOf = async (t) => (await db.query(`select encode(sha256(convert_to($1, 'UTF8')), 'hex') h`, [t])).rows[0].h;
const tokHash = await hashOf(tok.token);
await rejects(as(A, 'select ingestion_auth($1)', [tokHash]), /permission denied/);
await rejects(as(A, `select ingest_expense($1, '{}'::jsonb)`, [A]), /permission denied/);
assert.equal((await db.query('select ingestion_auth($1) u', [tokHash])).rows[0].u, A);
await rejects(db.query('select ingestion_auth($1)', [await hashOf('st_wrong')]), /invalid_token/);
await db.query(`update ingestion_tokens set window_count = 60 where id = $1`, [tok.id]);
await rejects(db.query('select ingestion_auth($1)', [tokHash]), /rate_limited/);
await db.query(`update ingestion_tokens set window_count = 0 where id = $1`, [tok.id]);
await rejects(as(B, 'select revoke_ingestion_token($1)', [tok.id]), /not_found/);
ok('ingestion keys: only a hash kept, own rows only, 60 uses an hour, checked only by the server');

await as(A, `insert into ingestion_settings (default_trip_id, route_by_trip_dates) values ($1, false)`, [trip]);
await rejects(as(C, `insert into ingestion_settings (default_trip_id) values ($1)`, [trip]), /row-level security/);
assert.equal((await as(B, 'select * from ingestion_settings')).length, 0);
const [{ id: catGroceries }] = (await db.query(`select id from expense_categories where key = 'groceries'`)).rows;
await as(A, `insert into merchant_category_map (merchant_pattern, category_id) values ('7-eleven', $1)`, [catGroceries]);
assert.equal((await as(B, 'select * from merchant_category_map')).length, 0);
ok('ingestion settings and learned categories: own rows only; default trip must be one of yours');

const item = (extra) => JSON.stringify({ client_id: '99999999-9999-4999-8999-999999999991', source: 'shortcut_wallet', amount: '89.00', currency: 'THB', merchant: '7-Eleven Silom', occurred_at: '2026-11-10T08:00:00Z', card_label: 'Max 1234', ...extra });
const [{ r: ing }] = (await db.query('select ingest_expense($1, $2::jsonb) r', [A, item({})])).rows;
assert.equal(ing.trip_id, trip);
assert.equal(ing.possible_duplicate, false);
const [pend] = await as(A, 'select * from expenses where id = $1', [ing.expense_id]);
assert.equal(pend.review_status, 'pending_review');
assert.equal(pend.source, 'shortcut_wallet');
assert.equal(pend.merchant, '7-Eleven Silom');
assert.equal(pend.created_by, A);
assert.equal(pend.category_id, catGroceries);
assert.equal(pend.payment_method, 'card');
assert.equal(Number(pend.amount_minor), 8900);
assert.equal(Number(pend.fx_fee_pct), Number((await db.query('select coalesce(m.card_fx_fee_pct, t.card_fx_fee_pct, 0) f from trip_members m join trips t on t.id = m.trip_id where m.id = $1', [mA])).rows[0].f));
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1', [ing.expense_id]))[0].n, 0);
assert.equal((await as(B, 'select count(*)::int n from expense_splits where expense_id = $1', [ing.expense_id]))[0].n, 0);
// The same payment sent again: the same expense
const [{ r: again }] = (await db.query('select ingest_expense($1, $2::jsonb) r', [A, item({})])).rows;
assert.equal(again.expense_id, ing.expense_id);
// Same amount 5 minutes later from the notification: kept, flagged as a possible duplicate
const [{ r: dup }] = (await db.query('select ingest_expense($1, $2::jsonb) r', [A, item({ client_id: '99999999-9999-4999-8999-999999999992', source: 'shortcut_notification', occurred_at: '2026-11-10T08:05:00Z' })])).rows;
assert.notEqual(dup.expense_id, ing.expense_id);
assert.equal(dup.possible_duplicate, true);
await rejects(db.query('select ingest_expense($1, $2::jsonb)', [C, item({ client_id: '99999999-9999-4999-8999-999999999993' })]), /no_trip/);
await rejects(db.query('select ingest_expense($1, $2::jsonb)', [A, item({ client_id: '99999999-9999-4999-8999-999999999994', source: 'manual' })]), /invalid_input/);
// B can't change or delete it; A confirms it (shared) and then B sees it
await rejects(as(B, 'select delete_expense($1, 1)', [ing.expense_id]), /not_found/);
const [conf] = await as(A, `select * from save_expense($1::jsonb, $2)`, [JSON.stringify({ ...pend, id: pend.id, splits: [{ member_id: mA }, { member_id: mB }], split_type: 'equal', review_status: 'confirmed', fx_fee_pct: Number(pend.fx_fee_pct), expense_splits: undefined }), pend.version]);
assert.equal(conf.review_status, 'confirmed');
assert.equal(conf.source, 'shortcut_wallet');
assert.equal((await as(B, 'select count(*)::int n from expenses where id = $1', [ing.expense_id]))[0].n, 1);
ok('ingested payments: pending and private until confirmed, idempotent, near-duplicates flagged, learned category');

// New fields through save_expense, and their limits
const [bk] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ source: 'smart_import', booking_details: { kind: 'flight', pnr: 'ABC123' }, billed_ils_minor: 12600 })]);
assert.equal(bk.source, 'smart_import');
assert.equal(bk.booking_details.pnr, 'ABC123');
assert.equal(Number(bk.billed_ils_minor), 12600);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ source: 'hacked' })]), /check/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ booking_details: { kind: 'x'.repeat(5000) } })]), /check/);
await as(A, 'select revoke_ingestion_token($1)', [tok.id]);
await rejects(db.query('select ingestion_auth($1)', [tokHash]), /invalid_token/);
ok('source, booking details and billed amount saved with an expense; bad values refused; revoked key stops working');

// Security hardening (0025): internal helpers closed to signed-out visitors; no TRUNCATE for API roles
await rejects(asAnon(`select is_private_to_other('${trip}')`), /permission denied/);
await rejects(asAnon(`select receipt_private_to_other('x')`), /permission denied/);
await rejects(as(A, 'truncate expenses'), /permission denied/);
await rejects(asAnon('truncate trips'), /permission denied/);
assert.equal((await as(A, 'select count(*)::int n from expenses where id = $1', [e1.id]))[0].n, 1);
ok('hardening: helpers not callable signed out, TRUNCATE refused, RLS reads still work');

// Trip checklist (0026): shared lists for the trip, "what I brought" only for its owner
const ck = (id, list, title) => as(A, 'insert into trip_checklist_items (id, trip_id, list_type, title) values ($1, $2, $3, $4) returning *', [id, trip, list, title]);
const [pack] = await ck('aaaaaaaa-0000-4000-8000-000000000001', 'to_pack', 'Passport');
assert.equal(pack.user_id, A);
await ck('aaaaaaaa-0000-4000-8000-000000000002', 'brought', 'Charger');
assert.equal((await as(B, 'select count(*)::int n from trip_checklist_items'))[0].n, 1);
assert.equal((await as(C, 'select count(*)::int n from trip_checklist_items'))[0].n, 0);
const [tick] = await as(B, 'update trip_checklist_items set is_checked = true where id = $1 returning is_checked', [pack.id]);
assert.equal(tick.is_checked, true);
assert.equal((await as(B, "update trip_checklist_items set title = 'x' where list_type = 'brought' returning id")).length, 0);
await rejects(as(B, 'update trip_checklist_items set trip_id = trip_id where id = $1', [pack.id]), /permission denied/);
await rejects(as(B, "insert into trip_checklist_items (trip_id, user_id, list_type, title) values ($1, $2, 'to_pack', 'x')", [trip, A]), /row-level security/);
await rejects(as(C, "insert into trip_checklist_items (trip_id, list_type, title) values ($1, 'to_pack', 'x')", [trip]), /row-level security/);
await rejects(as(A, "insert into trip_checklist_items (trip_id, list_type, title) values ($1, 'other', 'x')", [trip]), /check/);
await rejects(as(A, "insert into trip_checklist_items (trip_id, list_type, title) values ($1, 'to_pack', '  ')", [trip]), /check/);
await rejects(ck(pack.id, 'to_pack', 'Again'), /duplicate key/);
await rejects(asAnon('select * from trip_checklist_items'), /permission denied/);
assert.equal((await as(B, 'delete from trip_checklist_items where id = $1 returning id', [pack.id])).length, 1);
ok('checklist: shared lists for members, own "brought" list private, owner fixed, bad values refused');

// Voice expenses (0027): 'voice' source and field_sources saved; captures written by the server only, read by their sender
const [ve] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ client_id: 'bbbbbbbb-0000-4000-8000-000000000001', source: 'voice', field_sources: { amount: 'spoken', currency: 'default' } })]);
assert.equal(ve.source, 'voice');
assert.equal(ve.field_sources.currency, 'default');
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ field_sources: { x: 'y'.repeat(600) } })]), /check/);
await rejects(as(A, "insert into voice_captures (client_id, trip_id, user_id, input, status) values (gen_random_uuid(), $1, $2, 'audio', 'parsed')", [trip, A]), /permission denied/);
await db.query("insert into voice_captures (client_id, trip_id, user_id, input, status, transcript) values (gen_random_uuid(), $1, $2, 'audio', 'parsed', 'paid 85')", [trip, A]);
await db.query("insert into voice_captures (client_id, trip_id, user_id, input, status, expires_at) values (gen_random_uuid(), $1, $2, 'text', 'parsed', now() - interval '1 day')", [trip, A]);
assert.equal((await as(A, 'select count(*)::int n from voice_captures'))[0].n, 2);
assert.equal((await as(B, 'select count(*)::int n from voice_captures'))[0].n, 0);
await rejects(as(A, 'delete from voice_captures'), /permission denied/);
await rejects(as(A, 'select purge_voice_captures()'), /permission denied/);
await rejects(asAnon('select * from voice_captures'), /permission denied/);
await db.query('select purge_voice_captures()');
assert.equal((await db.query('select count(*)::int n from voice_captures')).rows[0].n, 1);
ok('voice: source and field sources saved, captures server-written, own-only, expired ones purged');

// Expense location (0028): optional position and place name, both or neither, sane ranges
const [loc] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ client_id: 'bbbbbbbb-0000-4000-8000-000000000002', lat: 13.7563, lng: 100.5018, location_name: 'Silom, Bangkok' })]);
assert.equal(loc.lat, 13.7563);
assert.equal(loc.location_name, 'Silom, Bangkok');
const [noLoc] = await as(A, `select * from save_expense($1::jsonb)`, [expense({ client_id: 'bbbbbbbb-0000-4000-8000-000000000003' })]);
assert.equal(noLoc.lat, null);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ lat: 95, lng: 10 })]), /check/);
await rejects(as(A, `select * from save_expense($1::jsonb)`, [expense({ lat: 10 })]), /check|location_pair/);
// An edit that doesn't send the location keeps it
const [kept] = await as(A, `select * from save_expense($1::jsonb, $2)`, [JSON.stringify({ ...JSON.parse(expense({})), id: loc.id }), loc.version]);
assert.equal(kept.location_name, 'Silom, Bangkok');
ok('location: saved with an expense, kept on edits, both-or-neither, ranges checked');

// No trip data for signed-out requests (0029): refused, never an empty list
for (const t of ['trips', 'trip_members', 'trip_invites', 'expenses', 'expense_splits', 'expense_categories', 'budgets', 'profiles', 'currencies']) {
  await rejects(asAnon(`select * from ${t} limit 1`), /permission denied/);
}
await rejects(asAnon(`insert into budgets (trip_id) values ('${trip}')`), /permission denied/);
await asAnon(`insert into client_errors (code, message, context) values ('unknown', 'still logs', 'test')`);
assert.ok((await as(A, `select * from trips`)).length > 0);
ok('anon: no trip data (refused, not an empty list); error log still writable; signed-in reads work');

// Trip created offline (0030): ids from the phone, a resend returns the same trip
{
  const T = 'cccccccc-0000-4000-8000-000000000001';
  const M = 'cccccccc-0000-4000-8000-000000000002';
  const call = (who) => as(who, `select create_trip('Offline trip', 'Partner A', null, null, 'THB', 'Asia/Bangkok', null, 50000, '#4F7CFF', $1, $2)`, [T, M]);
  assert.equal((await call(A))[0].create_trip, T);
  assert.equal((await call(A))[0].create_trip, T);
  assert.equal((await db.query(`select count(*)::int n from trips where id = $1`, [T])).rows[0].n, 1);
  const owner = (await db.query(`select id, role, user_id from trip_members where trip_id = $1`, [T])).rows;
  assert.deepEqual(owner.map((m) => [m.id, m.role, m.user_id]), [[M, 'owner', A]]);
  assert.equal((await db.query(`select count(*)::int n from budgets where trip_id = $1`, [T])).rows[0].n, 1);
  await rejects(call(B), /conflict/);
  // Without ids (older app versions) it still works
  assert.ok((await as(A, `select create_trip('Old app', 'Partner A')`))[0].create_trip);
  ok('create_trip: client ids, resend returns the same trip, someone else cannot claim it');
}

// 0032: expense write guards (removed members, review state and origin)
{
  const [{ create_trip: T }] = await as(A, `select create_trip('Guards', 'A')`);
  const [{ create_invite: c1 }] = await as(A, 'select create_invite($1)', [T]);
  await as(B, `select join_trip($1, 'B')`, [c1]);
  const [{ create_invite: c2 }] = await as(A, 'select create_invite($1)', [T]);
  await as(C, `select join_trip($1, 'C')`, [c2]);
  const ms = await as(A, 'select id, user_id from trip_members where trip_id = $1', [T]);
  const idOf = (u) => ms.find((m) => m.user_id === u).id;
  const [a, b, c] = [idOf(A), idOf(B), idOf(C)];
  const base = { trip_id: T, paid_by_member_id: a, amount_minor: 10000, currency: 'THB', fx_rate: '0.1', fx_is_manual: true, description: 'x', split_type: 'equal', splits: [{ member_id: a }, { member_id: b }, { member_id: c }] };
  const exp = (extra) => JSON.stringify({ ...base, ...extra });

  const [old] = await as(A, 'select * from save_expense($1::jsonb)', [exp({})]);
  await as(A, 'select remove_trip_member($1)', [c]);
  await rejects(as(A, 'select save_expense($1::jsonb)', [exp({})]), /member removed/);
  await rejects(as(A, 'select save_expense($1::jsonb)', [exp({ paid_by_member_id: c, split_type: 'personal', splits: [{ member_id: a }] })]), /invalid_payer/);
  const [ed] = await as(A, 'select * from save_expense($1::jsonb, $2)', [exp({ id: old.id, description: 'edited' }), old.version]);
  assert.equal(ed.description, 'edited');
  ok('removed member: not added to new expenses, kept on expenses they were already on');

  const two = { paid_by_member_id: b, splits: [{ member_id: a }, { member_id: b }] };
  const [mine] = await as(B, 'select * from save_expense($1::jsonb)', [exp({ ...two, source: 'shortcut_wallet' })]);
  assert.equal(mine.source, 'manual');
  const [still] = await as(B, 'select * from save_expense($1::jsonb, $2)', [exp({ ...two, id: mine.id, review_status: 'pending_review', source: 'voice' }), mine.version]);
  assert.equal(still.review_status, 'confirmed');
  assert.equal(still.source, 'manual');
  assert.equal((await as(A, 'select count(*)::int n from expenses where id = $1', [mine.id]))[0].n, 1);
  const [voice] = await as(B, 'select * from save_expense($1::jsonb)', [exp({ ...two, source: 'voice', review_status: 'pending_review' })]);
  assert.equal(voice.review_status, 'pending_review');
  assert.equal(voice.source, 'voice');
  const [approved] = await as(B, 'select * from save_expense($1::jsonb, $2)', [exp({ ...two, id: voice.id, review_status: 'confirmed' }), voice.version]);
  assert.equal(approved.review_status, 'confirmed');
  await rejects(as(A, 'select save_expense_trusted($1::jsonb, null)', [exp({})]), /permission denied/);
  ok('review state and origin: no Shortcut origin from the app, never back to pending, Approve still works');

  await db.query('update ingestion_settings set default_trip_id = $1 where user_id = $2', [T, A]);
  const [{ r: ingT }] = (await db.query('select ingest_expense($1, $2::jsonb) r', [A, item({ client_id: '99999999-9999-4999-8999-999999999032' })])).rows;
  assert.equal(ingT.trip_id, T);
  const split = (await db.query('select member_id from expense_splits where expense_id = $1', [ingT.expense_id])).rows.map((r) => r.member_id).sort();
  assert.deepEqual(split, [a, b].sort());
  await db.query('update ingestion_settings set default_trip_id = $1 where user_id = $2', [trip, A]);
  ok('Shortcut payments split only with current members');
}

console.log(`\n${passed} SQL checks passed`);
