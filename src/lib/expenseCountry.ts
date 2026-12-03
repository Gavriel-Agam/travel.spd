// The country of an expense (`vat_country`, shown as "Location" in the form):
// what it is inferred from, and the pass that fills in or corrects the
// country of a trip's older expenses from where they were really added.

import { validCoords } from './location';
import { countryForCurrency } from './taxFree';
import { dayKey } from './stats';
import { percent } from './money';
import type { Expense } from '@/types/db';

/** The app's home country: a place found there is a booking made before the trip, not a location. */
export const HOME_COUNTRY = 'IL';

/** Currencies used by one country only (shekels, dollars and euros are left out: no guess). */
const SINGLE_COUNTRY: Record<string, string> = {
  THB: 'TH', VND: 'VN', KHR: 'KH', LAK: 'LA', MMK: 'MM', IDR: 'ID', MYR: 'MY', PHP: 'PH', SGD: 'SG',
  JPY: 'JP', KRW: 'KR', CNY: 'CN', TWD: 'TW', HKD: 'HK', MOP: 'MO', INR: 'IN', LKR: 'LK', NPR: 'NP',
  MVR: 'MV', AED: 'AE', JOD: 'JO', EGP: 'EG', TRY: 'TR', GEL: 'GE', AMD: 'AM', AZN: 'AZ', MAD: 'MA',
  GBP: 'GB', CHF: 'CH', NOK: 'NO', SEK: 'SE', DKK: 'DK', ISK: 'IS', CZK: 'CZ', HUF: 'HU', PLN: 'PL',
  RON: 'RO', BGN: 'BG', RSD: 'RS', ALL: 'AL', MKD: 'MK', BAM: 'BA', UAH: 'UA', CAD: 'CA', MXN: 'MX',
  BRL: 'BR', ARS: 'AR', CLP: 'CL', PEN: 'PE', COP: 'CO', CRC: 'CR', AUD: 'AU', NZD: 'NZ', ZAR: 'ZA',
  KES: 'KE', TZS: 'TZ', UZS: 'UZ', KZT: 'KZ', MNT: 'MN',
};

/** The country a currency points to: a trip destination that uses it, else the one country that does. */
export function currencyCountry(currency: string, tripCountries: readonly string[] = []): string | null {
  return countryForCurrency(currency, tripCountries) ?? SINGLE_COUNTRY[currency] ?? null;
}

/** The country was chosen by hand in the form: nothing automatic changes it. */
export function isManualCountry(e: Pick<Expense, 'field_sources'>): boolean {
  return e.field_sources?.country === 'manual';
}

/** The marker kept with an expense whose country was chosen by hand (other markers kept). */
export function withManualCountry(sources: Record<string, string> | null | undefined): Record<string, string> {
  return { ...(sources ?? {}), country: 'manual' };
}

/**
 * The country for a new expense: picked by hand, else where the phone is now,
 * else the destination that uses the currency, else the last one used, else
 * the first destination. Where the phone is wins over "last used", so a new
 * country after a border crossing is picked up at once.
 */
export function defaultCountry(p: {
  picked?: string | null;
  here?: string | null;
  currency: string;
  tripCountries: readonly string[];
  last?: string | null;
}): string | null {
  const here = p.here && !(p.here === HOME_COUNTRY && !p.tripCountries.includes(HOME_COUNTRY)) ? p.here : null;
  return p.picked ?? here ?? countryForCurrency(p.currency, p.tripCountries) ?? p.last ?? p.tripCountries[0] ?? null;
}

export type CountryFix = { id: string; country: string };

/**
 * Which of a trip's expenses get a new country, and which:
 * 1. Added somewhere known (its position's country): that country wins over
 *    the one saved with it, which may be a stale default.
 * 2. No country yet: the currency's country, else the one country of the
 *    same day's expenses that were placed.
 * Never touched: chosen by hand, tax free (the refund depends on it),
 * waiting to be sent, not yours, payments between partners, and places in
 * the home country that isn't a destination (bookings made before the trip).
 * Running it again changes nothing (idempotent).
 */
export function reconcileCountries(
  expenses: readonly Expense[],
  opts: { cellCountry: (lat: number, lng: number) => string | null; tripCountries: readonly string[]; timeZone: string; userId: string | null },
): CountryFix[] {
  const homeIsDestination = opts.tripCountries.includes(HOME_COUNTRY);
  const placed = (e: Expense) => {
    if (!validCoords(e.lat, e.lng)) return null;
    const c = opts.cellCountry(e.lat!, e.lng!);
    return c && (c !== HOME_COUNTRY || homeIsDestination) ? c : null;
  };
  // Countries of each day's placed expenses (any author), for the neighbour rule
  const byDay = new Map<string, Set<string>>();
  for (const e of expenses) {
    if (e.kind !== 'expense' || e.deleted_at) continue;
    const c = placed(e);
    if (!c) continue;
    const d = dayKey(e.occurred_at, opts.timeZone);
    byDay.set(d, (byDay.get(d) ?? new Set()).add(c));
  }
  const out: CountryFix[] = [];
  for (const e of expenses) {
    if (e.kind !== 'expense' || e.deleted_at || e.pending || e.pending_op || e.review_status === 'pending_review') continue;
    if (!opts.userId || e.created_by !== opts.userId || isManualCountry(e) || e.tax_free) continue;
    const here = placed(e);
    if (here) {
      if (here !== e.vat_country) out.push({ id: e.id, country: here });
      continue;
    }
    // A place in the home country (not a destination) means "booked from home": leave it
    if (e.vat_country || validCoords(e.lat, e.lng)) continue;
    const day = byDay.get(dayKey(e.occurred_at, opts.timeZone));
    const guess = currencyCountry(e.currency, opts.tripCountries) ?? (day && day.size === 1 ? [...day][0] : null);
    if (guess) out.push({ id: e.id, country: guess });
  }
  return out;
}

export type CountryRow = { country: string | null; total: number; count: number; pct: number };

/** Spending per country (null: no country), largest first; payments between partners left out. */
export function byCountry(expenses: readonly Pick<Expense, 'kind' | 'vat_country' | 'amount_ils_minor'>[]): CountryRow[] {
  const map = new Map<string | null, { total: number; count: number }>();
  let all = 0;
  for (const e of expenses) {
    if (e.kind !== 'expense') continue;
    const key = e.vat_country ?? null;
    const row = map.get(key) ?? { total: 0, count: 0 };
    row.total += e.amount_ils_minor;
    row.count += 1;
    map.set(key, row);
    all += e.amount_ils_minor;
  }
  return [...map.entries()]
    .map(([country, r]) => ({ country, ...r, pct: percent(r.total, all) }))
    .sort((a, b) => (a.country === null) !== (b.country === null) ? (a.country === null ? 1 : -1) : b.total - a.total);
}
