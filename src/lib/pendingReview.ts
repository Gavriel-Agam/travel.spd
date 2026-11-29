// Home › Pending review ("ממתין לאישור"): payments added by the person's iOS
// Shortcuts wait here for one tap (the split last used in the trip), an edit, or dismissal.
import type { SaveExpenseInput } from '@/api/queries';
import type { Expense } from '@/types/db';
import { inputFromExpense } from './expenseOrder';
import { guessCategory, isDefaultCategory, type GuessCategory } from './merchantCategory';
import { sharesFromEntries, toSplitEntries, type SplitConfig, type SplitType } from './split';

/**
 * Waiting for a tap (a Shortcut payment, a voice expense with no payer yet):
 * not in any list, total, budget, balance or statistic until confirmed.
 */
export const isAwaitingReview = (e: Pick<Expense, 'review_status'>) => e.review_status === 'pending_review';

/** Only the expenses that count: everything except the ones waiting for review. */
export function confirmedOnly<T extends Pick<Expense, 'review_status'>>(list: readonly T[]): T[] {
  return list.filter((e) => !isAwaitingReview(e));
}

/** The person's own items waiting for review, newest first. */
export function pendingForMe(expenses: readonly Expense[], userId: string | null | undefined): Expense[] {
  if (!userId) return [];
  return expenses
    .filter((e) => e.review_status === 'pending_review' && e.created_by === userId && !e.deleted_at && e.kind === 'expense')
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
}

/**
 * The category a pending payment is confirmed (or its Edit opens) with: its own
 * when it has one, else one matched from the business name (lib/merchantCategory),
 * else Other.
 */
export function pendingCategory(e: Pick<Expense, 'category_id' | 'merchant' | 'description'>, categories: readonly GuessCategory[]): string | null {
  if (!isDefaultCategory(e.category_id, categories)) return e.category_id;
  return guessCategory([e.merchant, e.description].filter(Boolean).join(' '), categories) ?? e.category_id;
}

/** The edit that confirms it, with the payer and split chosen for it (lib/lastSplit `resolveLastUsed`) and its category. */
export function confirmInput(
  e: Expense,
  use: { payerId: string | null; splitType: SplitType; split: SplitConfig },
  categoryId: string | null = e.category_id,
): SaveExpenseInput {
  return {
    ...inputFromExpense(e),
    category_id: categoryId,
    paid_by_member_id: use.payerId,
    split_type: use.splitType,
    splits: toSplitEntries(use.split, use.payerId),
    review_status: 'confirmed',
  };
}

/**
 * The confirmed expense as the server will store it (same payer, split rows
 * and category), shown at once after Approve: the list never shows the
 * pending item's old split for a moment and then drops it.
 */
export function confirmedPreview(e: Expense, input: SaveExpenseInput): Expense {
  const shares = sharesFromEntries(input.split_type as SplitType, input.splits, input.paid_by_member_id, e.amount_ils_minor);
  return {
    ...e,
    category_id: input.category_id,
    paid_by_member_id: input.paid_by_member_id,
    split_type: input.split_type as SplitType,
    review_status: 'confirmed',
    expense_splits: shares.map((s) => ({ expense_id: e.id, member_id: s.memberId, weight: '1', share_pct: null, share_original_minor: null, share_ils_minor: s.share })),
  };
}

/**
 * Pending payments still on Other show the category matched from their
 * business name (the same one Approve and Edit use), e.g. ones that arrived
 * before the server matched categories.
 */
export function withPendingCategories(list: Expense[], categories: readonly GuessCategory[]): Expense[] {
  if (!categories.length || !list.some(isAwaitingReview)) return list;
  return list.map((e) => {
    if (!isAwaitingReview(e)) return e;
    const id = pendingCategory(e, categories);
    return id === e.category_id ? e : { ...e, category_id: id };
  });
}

/**
 * Approvals still being saved: a list fetched meanwhile (a refetch already
 * under way, another change in the trip) still has the pending row, so the
 * confirmed one is kept until the server's copy changes (newer version).
 */
export function withConfirming(list: Expense[], confirming: ReadonlyMap<string, { version: number; row: Expense }>): Expense[] {
  if (!confirming.size) return list;
  return list.map((e) => {
    const c = confirming.get(e.id);
    return c && isAwaitingReview(e) && e.version === c.version ? c.row : e;
  });
}

/** The key a merchant's category is learned under (same as the server's normalize_merchant). */
export function merchantPattern(merchant: string | null | undefined): string | null {
  const p = (merchant ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
  return p.length >= 2 ? p : null;
}

/** Another expense with the same amount and currency within 10 minutes: maybe the same payment twice. */
export function nearDuplicateOf(e: Expense, list: readonly Expense[]): Expense | null {
  const t = Date.parse(e.occurred_at);
  return (
    list.find(
      (x) => x.id !== e.id && !x.deleted_at && x.amount_minor === e.amount_minor && x.currency === e.currency && Math.abs(Date.parse(x.occurred_at) - t) <= 10 * 60_000,
    ) ?? null
  );
}
