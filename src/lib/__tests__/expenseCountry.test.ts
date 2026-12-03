import { describe, expect, it } from 'vitest';
import { byCountry, currencyCountry, defaultCountry, isManualCountry, reconcileCountries, withManualCountry } from '../expenseCountry';
import type { Expense } from '@/types/db';

const ME = 'u1';
const exp = (p: Partial<Expense>): Expense =>
  ({
    id: p.id ?? Math.random().toString(36).slice(2),
    trip_id: 't',
    kind: 'expense',
    created_by: ME,
    currency: 'USD',
    amount_minor: 1000,
    amount_ils_minor: 3700,
    occurred_at: '2026-11-20T08:00:00Z',
    vat_country: null,
    lat: null,
    lng: null,
    tax_free: false,
    field_sources: null,
    deleted_at: null,
    review_status: 'confirmed',
    version: 1,
    expense_splits: [],
    ...p,
  }) as Expense;

// Bangkok, Hanoi, Tel Aviv
const BKK = { lat: 13.7563, lng: 100.5018 };
const HAN = { lat: 21.0278, lng: 105.8342 };
const TLV = { lat: 32.0853, lng: 34.7818 };
const cells: Record<string, string> = { '13.76,100.50': 'TH', '21.03,105.83': 'VN', '32.09,34.78': 'IL' };
const opts = {
  cellCountry: (lat: number, lng: number) => cells[`${lat.toFixed(2)},${lng.toFixed(2)}`] ?? null,
  tripCountries: ['VN', 'TH'],
  timeZone: 'Asia/Bangkok',
  userId: ME,
};

describe('defaultCountry', () => {
  it('where the phone is wins over the last country used (border crossing)', () => {
    expect(defaultCountry({ here: 'TH', last: 'VN', currency: 'USD', tripCountries: ['VN', 'TH'] })).toBe('TH');
  });
  it('a hand pick wins over everything', () => {
    expect(defaultCountry({ picked: 'VN', here: 'TH', currency: 'THB', tripCountries: ['VN', 'TH'] })).toBe('VN');
  });
  it('no position: the currency, then the last one, then the first destination', () => {
    expect(defaultCountry({ currency: 'THB', last: 'VN', tripCountries: ['VN', 'TH'] })).toBe('TH');
    expect(defaultCountry({ currency: 'USD', last: 'TH', tripCountries: ['VN', 'TH'] })).toBe('TH');
    expect(defaultCountry({ currency: 'USD', tripCountries: ['VN', 'TH'] })).toBe('VN');
  });
  it('at home (not a destination) the position is ignored', () => {
    expect(defaultCountry({ here: 'IL', currency: 'USD', tripCountries: ['VN'] })).toBe('VN');
  });
});

describe('currencyCountry', () => {
  it('maps one-country currencies, not shared ones', () => {
    expect(currencyCountry('VND')).toBe('VN');
    expect(currencyCountry('THB')).toBe('TH');
    expect(currencyCountry('USD')).toBeNull();
    expect(currencyCountry('ILS')).toBeNull();
  });
});

describe('manual marker', () => {
  it('keeps the other markers', () => {
    const s = withManualCountry({ amount: 'voice' });
    expect(s).toEqual({ amount: 'voice', country: 'manual' });
    expect(isManualCountry({ field_sources: s })).toBe(true);
    expect(isManualCountry({ field_sources: null })).toBe(false);
  });
});

describe('reconcileCountries', () => {
  it('the place wins over a stale country', () => {
    const e = exp({ id: 'a', ...BKK, vat_country: 'VN' });
    expect(reconcileCountries([e], opts)).toEqual([{ id: 'a', country: 'TH' }]);
  });
  it('fills a missing country from the place', () => {
    expect(reconcileCountries([exp({ id: 'a', ...HAN })], opts)).toEqual([{ id: 'a', country: 'VN' }]);
  });
  it('leaves hand-picked, tax-free, pending, others\' and payments alone', () => {
    const list = [
      exp({ ...BKK, vat_country: 'VN', field_sources: { country: 'manual' } }),
      exp({ ...BKK, vat_country: 'VN', tax_free: true }),
      exp({ ...BKK, vat_country: 'VN', pending: 'waiting' }),
      exp({ ...BKK, vat_country: 'VN', created_by: 'u2' }),
      exp({ ...BKK, vat_country: 'VN', kind: 'settlement' }),
    ];
    expect(reconcileCountries(list, opts)).toEqual([]);
  });
  it('a place at home (booked before the trip) is not a location', () => {
    expect(reconcileCountries([exp({ ...TLV, vat_country: 'VN' }), exp({ ...TLV })], opts)).toEqual([]);
  });
  it('no place: the currency, else the same day\'s placed expenses', () => {
    const list = [
      exp({ id: 'a', currency: 'VND' }),
      exp({ id: 'b', currency: 'USD', occurred_at: '2026-11-21T05:00:00Z' }),
      exp({ id: 'c', ...BKK, vat_country: 'TH', occurred_at: '2026-11-21T09:00:00Z', created_by: 'u2' }),
      exp({ id: 'd', currency: 'USD', occurred_at: '2026-11-25T05:00:00Z' }),
    ];
    expect(reconcileCountries(list, opts)).toEqual([
      { id: 'a', country: 'VN' },
      { id: 'b', country: 'TH' },
    ]);
  });
  it('running it on its own result changes nothing', () => {
    const list = [exp({ id: 'a', ...BKK, vat_country: 'VN' }), exp({ id: 'b', currency: 'VND' })];
    const fixed = reconcileCountries(list, opts);
    const after = list.map((e) => ({ ...e, vat_country: fixed.find((f) => f.id === e.id)?.country ?? e.vat_country }));
    expect(reconcileCountries(after, opts)).toEqual([]);
  });
});

describe('byCountry', () => {
  it('totals per country, largest first, no-country last', () => {
    const rows = byCountry([
      exp({ vat_country: 'VN', amount_ils_minor: 100 }),
      exp({ vat_country: 'TH', amount_ils_minor: 300 }),
      exp({ vat_country: null, amount_ils_minor: 500 }),
      exp({ vat_country: 'TH', amount_ils_minor: 100, kind: 'settlement' }),
    ]);
    expect(rows.map((r) => [r.country, r.total, r.count])).toEqual([
      ['TH', 300, 1],
      ['VN', 100, 1],
      [null, 500, 1],
    ]);
    expect(rows[0].pct).toBeCloseTo(33.3, 1);
  });
});
