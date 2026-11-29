import type { TFunction } from 'i18next';

/** Built-in payment methods, in the order they are offered. */
export const BUILTIN_PAYMENTS = [
  { key: 'card', icon: '💳', color: '#3366FF' },
  { key: 'cash', icon: '💵', color: '#22C55E' },
  { key: 'bit', icon: '📲', color: '#0BB3C5' },
] as const;

/**
 * No longer offered when adding an expense, still shown on expenses that have
 * them: bank transfer (removed from the list 2026-11-11; settle-ups are still
 * recorded as transfers) and "other".
 */
const LEGACY_PAYMENTS = [{ key: 'transfer', icon: '🏦', color: '#7A5AF8' }] as const;
const KNOWN = [...BUILTIN_PAYMENTS, ...LEGACY_PAYMENTS];

const BUILTIN_KEYS = new Set<string>(['card', 'cash', 'bit', 'transfer', 'other', 'unknown']);
const CUSTOM_COLORS = ['#F79009', '#E05BD8', '#14B8A6', '#EF4444', '#8B5CF6', '#FFB020'];

export const MAX_CUSTOM_PAYMENTS = 20;
export const PAYMENT_NAME_MAX = 30;

export function isBuiltinPayment(key: string) {
  return BUILTIN_KEYS.has(key);
}

// ---------------------------------------------------------------- the trip's list

/**
 * One payment method of a trip (trips.payment_config, in order). `key` is what
 * expenses store and never changes: a built-in key, or a custom method's name
 * when it was added. `name`, `icon` and `currency` are the trip's edits.
 * A deleted one that was renamed or got another icon stays as `deleted`, so
 * past expenses still show it as it was.
 */
export type PaymentEntry = { key: string; name?: string | null; icon?: string | null; currency?: string | null; deleted?: boolean };

const validEntry = (e: unknown): e is PaymentEntry =>
  !!e && typeof e === 'object' && typeof (e as PaymentEntry).key === 'string' && (e as PaymentEntry).key.trim().length > 0;

/** The trip's methods in order, deleted ones included (for labels). Before any edit: the built-ins, then the trip's own. */
export function paymentEntries(trip: { payment_methods?: string[] | null; payment_config?: unknown } | null | undefined): PaymentEntry[] {
  const cfg = trip?.payment_config;
  if (Array.isArray(cfg)) return cfg.filter(validEntry);
  return [...BUILTIN_PAYMENTS.map((p) => ({ key: p.key as string })), ...(trip?.payment_methods ?? []).map((key) => ({ key }))];
}

/** The ones offered in the expense form, in the trip's order. */
export const activePayments = (entries: readonly PaymentEntry[]) => entries.filter((e) => !e.deleted);

/** Built-ins are translated unless renamed; the trip's own methods show their name. */
export function paymentLabel(key: string, t: TFunction, entries?: readonly PaymentEntry[]) {
  const name = entries?.find((e) => e.key === key)?.name?.trim();
  if (name) return name;
  return isBuiltinPayment(key) ? t(`payment.${key}`) : key;
}

export function paymentIcon(key: string, entries?: readonly PaymentEntry[]) {
  const icon = entries?.find((e) => e.key === key)?.icon;
  if (icon) return icon;
  return KNOWN.find((p) => p.key === key)?.icon ?? (key === 'other' ? '🧾' : '🏷️');
}

/** Icons offered when editing a method. */
export const PAYMENT_ICONS = ['💳', '💵', '📲', '🏦', '🪙', '💶', '💷', '💴', '💰', '🧾', '🎁', '🏷️'];

const clean = (e: PaymentEntry): PaymentEntry => {
  const out: PaymentEntry = { key: e.key };
  if (e.name?.trim()) out.name = e.name.trim();
  if (e.icon) out.icon = e.icon;
  if (e.currency) out.currency = e.currency;
  if (e.deleted) out.deleted = true;
  return out;
};

/** Names already in use (stored keys and shown names), except the method being renamed. */
function namesInUse(entries: readonly PaymentEntry[], t: TFunction, except?: string): string[] {
  return entries.filter((e) => e.key !== except).flatMap((e) => [e.key, ...(e.deleted ? [] : [paymentLabel(e.key, t, entries)])]);
}

const tidy = (input: string) => input.trim().replace(/\s+/g, ' ');

/**
 * Adds a method by name, or null when it can't be added (empty, too long,
 * already listed, or the limit). A deleted built-in or own method with that
 * name comes back instead of a second one.
 */
export function addPaymentEntry(entries: readonly PaymentEntry[], input: string, t: TFunction): { entries: PaymentEntry[]; key: string } | null {
  const name = tidy(input);
  if (!name || name.length > PAYMENT_NAME_MAX) return null;
  const lower = name.toLocaleLowerCase();
  const active = activePayments(entries);
  const back =
    KNOWN.find((p) => (p.key === lower || t(`payment.${p.key}`).toLocaleLowerCase() === lower) && !active.some((e) => e.key === p.key))?.key ??
    entries.find((e) => e.deleted && (e.key.toLocaleLowerCase() === lower || e.name?.toLocaleLowerCase() === lower))?.key;
  if (back) {
    const old = entries.find((e) => e.key === back);
    const rest = entries.filter((e) => e.key !== back);
    return { entries: [...activePayments(rest), clean({ ...old, key: back, deleted: false }), ...rest.filter((e) => e.deleted)], key: back };
  }
  const builtinNames = KNOWN.flatMap((p) => [p.key, t(`payment.${p.key}`)]);
  if ([...builtinNames, ...namesInUse(entries, t)].some((n) => n.toLocaleLowerCase() === lower)) return null;
  if (active.filter((e) => !isBuiltinPayment(e.key)).length >= MAX_CUSTOM_PAYMENTS) return null;
  return { entries: [...active, { key: name }, ...entries.filter((e) => e.deleted)], key: name };
}

/** A new shown name for a method, or null when empty, too long, or another method's name. */
export function renamePayment(entries: readonly PaymentEntry[], key: string, input: string, t: TFunction): string | null {
  const name = tidy(input);
  if (!name || name.length > PAYMENT_NAME_MAX) return null;
  const lower = name.toLocaleLowerCase();
  const others = [...KNOWN.filter((p) => p.key !== key).flatMap((p) => [p.key, t(`payment.${p.key}`)]), ...namesInUse(entries, t, key)];
  return others.some((n) => n.toLocaleLowerCase() === lower) ? null : name;
}

/** Changes a method's name, icon or currency (a name or icon equal to the default is not stored). */
export function editPaymentEntry(
  entries: readonly PaymentEntry[],
  key: string,
  fields: { name: string | null; icon: string | null; currency: string | null },
  t: TFunction,
): PaymentEntry[] {
  const defaultName = isBuiltinPayment(key) ? t(`payment.${key}`) : key;
  const defaultIcon = paymentIcon(key);
  return entries.map((e) =>
    e.key === key
      ? clean({
          ...e,
          name: fields.name && fields.name !== defaultName ? fields.name : null,
          icon: fields.icon && fields.icon !== defaultIcon ? fields.icon : null,
          currency: fields.currency,
        })
      : e,
  );
}

/** Takes a method out of the list. Past expenses keep it; a renamed or re-iconed one is kept hidden so they still show it as it was. */
export function deletePaymentEntry(entries: readonly PaymentEntry[], key: string): PaymentEntry[] {
  return entries.flatMap((e) => (e.key !== key ? [e] : e.name || e.icon ? [{ ...clean(e), deleted: true }] : []));
}

/** The offered methods in a new order (deleted ones stay after them). */
export function reorderPayments(entries: readonly PaymentEntry[], keys: readonly string[]): PaymentEntry[] {
  const active = activePayments(entries);
  const byKey = new Map(active.map((e) => [e.key, e]));
  const ordered = keys.map((k) => byKey.get(k)).filter((e): e is PaymentEntry => !!e);
  return [...ordered, ...active.filter((e) => !keys.includes(e.key)), ...entries.filter((e) => e.deleted)];
}

/** The trip's own methods as older versions of the app read them (trips.payment_methods). */
export function legacyPaymentMethods(entries: readonly PaymentEntry[]): string[] {
  return activePayments(entries)
    .map((e) => e.key)
    .filter((k) => !isBuiltinPayment(k))
    .slice(0, MAX_CUSTOM_PAYMENTS);
}

/** A steady colour per method for charts (custom names get one from a small palette). */
export function paymentColor(key: string, fallback: string) {
  const builtin = KNOWN.find((p) => p.key === key)?.color;
  if (builtin) return builtin;
  if (key === 'other') return '#F79009';
  if (key === 'unknown') return fallback;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CUSTOM_COLORS[h % CUSTOM_COLORS.length];
}

/**
 * A new custom method, cleaned up, or null when it can't be added: empty, too
 * long, the name of a built-in, or already in the list (any letter case).
 */
export function cleanPaymentName(input: string, existing: readonly string[], t: TFunction): string | null {
  const name = input.trim().replace(/\s+/g, ' ');
  if (!name || name.length > PAYMENT_NAME_MAX) return null;
  const lower = name.toLocaleLowerCase();
  // Names of built-in and older methods too, so two different entries never carry the same name
  const builtinNames = KNOWN.map((p) => [p.key, t(`payment.${p.key}`)]).flat();
  if (builtinNames.some((n) => n.toLocaleLowerCase() === lower)) return null;
  if (existing.some((n) => n.toLocaleLowerCase() === lower)) return null;
  return name;
}

/**
 * The payment method a new expense starts with: the one used last in this
 * trip, else the one used last anywhere, as long as this trip offers it (a
 * built-in or one of the trip's own). Null: nothing chosen yet.
 */
export function lastPaymentFor(
  byTrip: Record<string, string>,
  lastAnywhere: string | null,
  tripId: string,
  custom: readonly string[],
  /** The trip's offered methods (`activePayments`), when known: these and only these. */
  offeredKeys?: readonly string[],
): string | null {
  const offered = (key: string | null | undefined): key is string =>
    !!key && (offeredKeys ? offeredKeys.includes(key) : BUILTIN_PAYMENTS.some((p) => p.key === key) || custom.includes(key));
  const own = byTrip[tripId];
  if (offered(own)) return own;
  return offered(lastAnywhere) ? lastAnywhere : null;
}
