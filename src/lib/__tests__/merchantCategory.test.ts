import { describe, expect, it } from 'vitest';
import { guessCategory, isDefaultCategory, type GuessCategory } from '../merchantCategory';
import { confirmedPreview, confirmInput, pendingCategory, withConfirming, withPendingCategories } from '../pendingReview';
import type { Expense } from '@/types/db';

const builtIns: GuessCategory[] = ['accommodation', 'restaurants', 'street_food', 'transportation', 'flights', 'shopping', 'activities', 'nightlife', 'groceries', 'health', 'other'].map((k) => ({
  id: k,
  key: k,
  name: k,
}));
const coffee: GuessCategory = { id: 'my-coffee', key: null, name: 'קפה', icon: '☕️' };
const grab: GuessCategory = { id: 'my-grab', key: null, name: 'Grab', icon: 'b:grab' };
const archived: GuessCategory = { id: 'old', key: null, name: 'אגרות', archived: true };

describe('guessCategory', () => {
  const cats = [...builtIns, coffee, grab, archived];
  it.each([
    ['Every Half Coffee', 'my-coffee'],
    ['STARBUCKS #1234', 'my-coffee'],
    ['Café de Flore', 'my-coffee'],
    ['ארומה תל אביב', 'my-coffee'],
    ['בית קפה גרג', 'my-coffee'],
    ['Grab* A-12345', 'my-grab'],
    ['7-Eleven Silom', 'groceries'],
    ['7eleven_1161', 'groceries'],
    ['Vnpay*ivegan 92axt', 'restaurants'],
    ['Cong Ty Tnhh Uniqlo Vn', 'shopping'],
    ['Pharmacity 123', 'health'],
    ['Novotel Hotel Danang', 'accommodation'],
    ['VietJet Air', 'flights'],
    ['סופר פארם', 'health'],
    ['Payoo-Wrm 1j', null],
    ['', null],
  ])('%s → %s', (text, id) => {
    expect(guessCategory(text, cats)).toBe(id);
  });

  it('coffee falls back to Restaurants when the trip has no coffee category', () => {
    expect(guessCategory('Highlands Coffee', builtIns)).toBe('restaurants');
  });
  it('skips hidden built-ins and never returns Other', () => {
    const hidden = builtIns.map((c) => (c.key === 'groceries' ? { ...c, hidden: true } : c));
    expect(guessCategory('Lotte Mart', hidden)).toBeNull();
  });
  it('a two-letter Hebrew word matches only as a whole word', () => {
    expect(guessCategory('ברגר', builtIns)).toBeNull();
    expect(guessCategory('בר הים', builtIns)).toBe('nightlife');
  });
  it('isDefaultCategory: none or Other', () => {
    expect(isDefaultCategory(null, builtIns)).toBe(true);
    expect(isDefaultCategory('other', builtIns)).toBe(true);
    expect(isDefaultCategory('restaurants', builtIns)).toBe(false);
  });
});

const pending = {
  id: 'e1',
  trip_id: 't',
  kind: 'expense',
  paid_by_member_id: 'noa',
  amount_minor: 10000,
  currency: 'THB',
  fx_rate: '0.1',
  fx_source: 'auto',
  fx_rate_date: null,
  fx_fetched_at: null,
  fx_is_manual: false,
  amount_ils_minor: 1000,
  category_id: 'other',
  description: 'Every Half Coffee',
  merchant: 'Every Half Coffee',
  notes: null,
  occurred_at: '2026-11-29T08:00:00Z',
  receipt_path: null,
  payment_method: null,
  split_type: 'equal',
  review_status: 'pending_review',
  version: 2,
  expense_splits: ['noa', 'dan', 'gal'].map((m) => ({ expense_id: 'e1', member_id: m, weight: '1', share_pct: null, share_original_minor: null, share_ils_minor: 333 })),
} as unknown as Expense;

describe('pending Approve', () => {
  it('a pending payment on Other gets the matched category; one already chosen keeps it', () => {
    expect(pendingCategory(pending, [...builtIns, coffee])).toBe('my-coffee');
    expect(pendingCategory({ ...pending, category_id: 'shopping' }, [...builtIns, coffee])).toBe('shopping');
  });
  it('the row shown at once has the same payer and split rows as the save (shared pot: none of the old chips)', () => {
    const input = confirmInput(pending, { payerId: null, splitType: 'equal', split: { type: 'equal', memberIds: ['noa', 'dan'] } }, 'my-coffee');
    const shown = confirmedPreview(pending, input);
    expect(shown.paid_by_member_id).toBeNull();
    expect(shown.category_id).toBe('my-coffee');
    expect(shown.review_status).toBe('confirmed');
    expect(shown.expense_splits.map((s) => [s.member_id, s.share_ils_minor]).sort()).toEqual([
      ['dan', 500],
      ['noa', 500],
    ]);
  });
  it('a payer and an equal split keep their split rows', () => {
    const input = confirmInput(pending, { payerId: 'dan', splitType: 'equal', split: { type: 'equal', memberIds: ['noa', 'dan'] } });
    const shown = confirmedPreview(pending, input);
    expect(shown.paid_by_member_id).toBe('dan');
    expect(shown.expense_splits.reduce((a, s) => a + s.share_ils_minor, 0)).toBe(1000);
  });
});

describe('pending rows in the lists', () => {
  it('a pending payment on Other shows its matched category; confirmed ones are left alone', () => {
    const confirmed = { ...pending, id: 'e2', review_status: 'confirmed' } as Expense;
    const [p, c] = withPendingCategories([pending, confirmed], [...builtIns, coffee]);
    expect(p.category_id).toBe('my-coffee');
    expect(c.category_id).toBe('other');
  });
  it('an approval being saved stays approved over a list fetched meanwhile, until the server copy changes', () => {
    const input = confirmInput(pending, { payerId: null, splitType: 'equal', split: { type: 'equal', memberIds: ['noa', 'dan'] } }, 'my-coffee');
    const row = confirmedPreview(pending, input);
    const busy = new Map([['e1', { version: 2, row }]]);
    expect(withConfirming([pending], busy)[0]).toBe(row);
    const saved = { ...row, version: 3 } as Expense;
    expect(withConfirming([saved], busy)[0]).toBe(saved);
  });
});
