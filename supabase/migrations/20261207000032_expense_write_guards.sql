-- Expense write guards (0032). Two fixes from the security audit:
--
-- 1. The app could set any expense's review state and origin through
--    save_expense. Marking a saved expense "pending review" again hid it from
--    everyone but its creator (is_private_to_other), so one member could take
--    an expense out of the others' balances. Now, from the app:
--    - a new expense may start as pending (voice items with no clear payer do)
--      but can't claim to come from an iOS Shortcut;
--    - on an edit the origin never changes, and the review state can only
--      move to "confirmed" (Approve). It can't go back to pending.
--    The Shortcut path (ingest_expense) keeps setting both, through the
--    internal save_expense_trusted, which the app can't call.
--
-- 2. Members removed from a trip could still be chosen as the payer or in a
--    split, and Shortcut payments split "equally" with them too. Now a removed
--    member is refused unless they were already on that expense (editing an
--    old expense keeps its history). ingest_expense ignores removed members.

-- The previous public entry point becomes internal
alter function public.save_expense(jsonb, int) rename to save_expense_trusted;
revoke all on function public.save_expense_trusted(jsonb, int) from public, anon, authenticated;

create function public.save_expense(p_expense jsonb, p_expected_version int default null)
returns public.expenses
language plpgsql security definer set search_path = public
as $$
declare
  v_e jsonb := p_expense;
  v_id uuid := (p_expense ->> 'id')::uuid;
  v_payer uuid := (p_expense ->> 'paid_by_member_id')::uuid;
  v_old_payer uuid;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if not is_trip_member((p_expense ->> 'trip_id')::uuid) then raise exception 'forbidden'; end if;

  if v_id is null then
    -- Only the server adds Shortcut payments
    if v_e ->> 'source' in ('shortcut_notification', 'shortcut_wallet', 'shortcut_share') then
      v_e := v_e || jsonb_build_object('source', 'manual');
    end if;
  else
    -- Where an expense came from is set once, when it is added
    v_e := v_e - 'source';
    -- Approve only: a saved expense never goes back to waiting for review
    if coalesce(v_e ->> 'review_status', '') <> 'confirmed' then
      v_e := v_e - 'review_status';
    end if;
    select paid_by_member_id into v_old_payer from expenses where id = v_id;
  end if;

  -- A removed member can't be added to an expense (one already on it stays)
  if v_payer is not null
     and exists (select 1 from trip_members where id = v_payer and removed_at is not null)
     and v_old_payer is distinct from v_payer then
    raise exception 'invalid_payer';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(v_e -> 'splits', '[]'::jsonb)) s
    join trip_members m on m.id = (s ->> 'member_id')::uuid
    where m.removed_at is not null
      and (v_id is null or not exists (
        select 1 from expense_splits es where es.expense_id = v_id and es.member_id = m.id
      ))
  ) then
    raise exception 'invalid_split: member removed';
  end if;

  return save_expense_trusted(v_e, p_expected_version);
end;
$$;
revoke all on function public.save_expense(jsonb, int) from public, anon;
grant execute on function public.save_expense(jsonb, int) to authenticated;

-- ingest_expense (0024): only current members, and the trusted save
create or replace function public.ingest_expense(p_user uuid, p_item jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_when timestamptz := coalesce((p_item ->> 'occurred_at')::timestamptz, now());
  v_amount bigint;
  v_currency text := upper(nullif(p_item ->> 'currency', ''));
  v_merchant text := nullif(left(trim(p_item ->> 'merchant'), 120), '');
  v_norm text := normalize_merchant(p_item ->> 'merchant');
  v_client uuid := (p_item ->> 'client_id')::uuid;
  v_kind text := p_item -> 'booking_details' ->> 'kind';
  v_set ingestion_settings%rowtype;
  v_trip trips%rowtype;
  v_member trip_members%rowtype;
  v_rate text := '1';
  v_rate_date date;
  v_rate_source text := 'par';
  v_fee numeric := 0;
  v_cat uuid;
  v_splits jsonb;
  v_dup boolean;
  v_row expenses%rowtype;
begin
  if p_user is null or v_client is null then raise exception 'invalid_input'; end if;
  if coalesce(p_item ->> 'source', '') not in ('shortcut_notification', 'shortcut_wallet', 'shortcut_share') then
    raise exception 'invalid_input';
  end if;
  -- Act as that person for the checks inside save_expense
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);

  select * into v_set from ingestion_settings where user_id = p_user;
  if not found then
    v_set.route_by_trip_dates := true;
    v_set.default_split_mode := 'equal';
  end if;

  -- The trip whose dates include the payment, else the default trip (only trips the person is still in)
  if v_set.route_by_trip_dates then
    select t.* into v_trip from trips t
    join trip_members m on m.trip_id = t.id and m.user_id = p_user and m.removed_at is null
    where t.start_date is not null
      and t.start_date <= (v_when at time zone t.timezone)::date
      and coalesce(t.end_date, t.start_date) >= (v_when at time zone t.timezone)::date
    order by t.start_date desc limit 1;
  end if;
  if v_trip.id is null and v_set.default_trip_id is not null then
    select t.* into v_trip from trips t
    join trip_members m on m.trip_id = t.id and m.user_id = p_user and m.removed_at is null
    where t.id = v_set.default_trip_id;
  end if;
  if v_trip.id is null then raise exception 'no_trip'; end if;

  select * into v_member from trip_members where trip_id = v_trip.id and user_id = p_user and removed_at is null;
  v_currency := coalesce(v_currency, v_trip.default_currency);
  select round((p_item ->> 'amount')::numeric * power(10, c.minor_units))::bigint into v_amount from currencies c where c.code = v_currency;
  if not found then raise exception 'invalid_currency'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'invalid_amount'; end if;

  -- The published rate for that day (or the latest), and the person's card fee
  if v_currency <> v_trip.home_currency then
    select r.rate, r.rate_date, r.source into v_rate, v_rate_date, v_rate_source
    from ils_rates((v_when at time zone v_trip.timezone)::date) r where r.currency = v_currency;
    if v_rate is null then
      select r.rate, r.rate_date, r.source into v_rate, v_rate_date, v_rate_source from ils_rates(current_date) r where r.currency = v_currency;
    end if;
    if v_rate is null then raise exception 'no_rate'; end if;
    v_fee := coalesce(v_member.card_fx_fee_pct, v_trip.card_fx_fee_pct, 0);
  end if;

  -- Category: learned for this merchant, else from the booking, else Other
  if v_norm <> '' then
    select mc.category_id into v_cat from merchant_category_map mc
    join expense_categories c on c.id = mc.category_id and (c.trip_id is null or c.trip_id = v_trip.id)
    where mc.user_id = p_user and (mc.merchant_pattern = v_norm or position(mc.merchant_pattern in v_norm) > 0)
    order by (mc.merchant_pattern = v_norm) desc, char_length(mc.merchant_pattern) desc limit 1;
  end if;
  if v_cat is null then
    select id into v_cat from expense_categories where trip_id is null
      and key = case v_kind when 'flight' then 'flights' when 'hotel' then 'accommodation' else 'other' end;
  end if;

  if v_set.default_split_mode = 'personal' then
    v_splits := jsonb_build_array(jsonb_build_object('member_id', v_member.id));
  else
    select jsonb_agg(jsonb_build_object('member_id', id)) into v_splits
    from trip_members where trip_id = v_trip.id and removed_at is null;
  end if;

  -- Same amount and currency within 10 minutes: probably the same payment sent twice
  select exists (
    select 1 from expenses e
    where e.trip_id = v_trip.id and e.deleted_at is null and e.amount_minor = v_amount and e.currency = v_currency
      and abs(extract(epoch from e.occurred_at - v_when)) <= 600 and e.client_id is distinct from v_client
  ) into v_dup;

  v_row := save_expense_trusted(jsonb_build_object(
    'client_id', v_client,
    'trip_id', v_trip.id,
    'paid_by_member_id', v_member.id,
    'amount_minor', v_amount,
    'currency', v_currency,
    'fx_rate', v_rate,
    'fx_rate_date', v_rate_date,
    'fx_is_manual', false,
    'fx_fee_pct', v_fee,
    'category_id', v_cat,
    'description', left(coalesce(nullif(trim(p_item ->> 'title'), ''), v_merchant, ''), 120),
    'notes', nullif(left(trim(p_item ->> 'card_label'), 200), ''),
    'occurred_at', v_when,
    'payment_method', 'card',
    'split_type', case when v_set.default_split_mode = 'personal' then 'personal' else 'equal' end,
    'splits', v_splits,
    'source', p_item ->> 'source',
    'external_id', p_item ->> 'external_id',
    'merchant', v_merchant,
    'review_status', 'pending_review',
    'booking_details', p_item -> 'booking_details'
  ), null);
  return jsonb_build_object('expense_id', v_row.id, 'trip_id', v_trip.id, 'possible_duplicate', v_dup);
end;
$$;
revoke all on function public.ingest_expense(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_expense(uuid, jsonb) to service_role;
