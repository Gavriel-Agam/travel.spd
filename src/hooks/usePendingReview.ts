import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { keys } from '@/api/queries';
import { resolveLastUsed } from '@/lib/lastSplit';
import { confirmedPreview, confirmInput, merchantPattern, pendingCategory } from '@/lib/pendingReview';
import { isDefaultCategory } from '@/lib/merchantCategory';
import { saveOwnLatest } from '@/lib/expenseVersion';
import { supabase } from '@/lib/supabase';
import { useUserId } from '@/providers/AuthProvider';
import { useOutbox } from '@/store/outbox';
import { usePrefs } from '@/store/prefs';
import type { Category, Expense, Member } from '@/types/db';

/** Remembers the category chosen for a merchant (the next payment there gets it). Best effort. Other is never learned: it would stop the business name from being matched. */
export function learnMerchantCategory(merchant: string | null | undefined, categoryId: string | null | undefined, categories: readonly Category[]) {
  const pattern = merchantPattern(merchant);
  if (!pattern || isDefaultCategory(categoryId, categories) || !onlineManager.isOnline()) return;
  void supabase.auth.getUser().then(({ data }) => {
    const uid = data.user?.id;
    if (!uid) return;
    return supabase.from('merchant_category_map').upsert({ user_id: uid, merchant_pattern: pattern, category_id: categoryId }, { onConflict: 'user_id,merchant_pattern' });
  });
}

/** Approvals on their way to the server, by expense id (lib/pendingReview `withConfirming`). */
export const confirming = new Map<string, { version: number; row: Expense }>();

/**
 * One-tap Approve from Home, with the payer and split last saved in this trip
 * (lib/lastSplit; none yet, or alone in the trip: personal to the payer), and
 * a category matched from the business name when it is still Other. The list
 * shows the confirmed expense at once, exactly as it is saved. Queued while offline.
 */
export function useConfirmPending(tripId: string, members: readonly Member[], meId: string | null, categories: readonly Category[]) {
  const qc = useQueryClient();
  const userId = useUserId();
  return (e: Expense) => {
    const prefs = usePrefs.getState();
    const ids = members.map((m) => m.id);
    const use = resolveLastUsed({ paidBy: e.paid_by_member_id, lastPayer: prefs.lastPayer[tripId], last: prefs.lastUsedSplit[tripId], legacy: prefs.lastSplit[tripId] }, ids, meId);
    const input = confirmInput(e, use, pendingCategory(e, categories));
    // Out of the inbox at once, with the payer, split and category it is saved with.
    // A fetch already under way would bring back the pending row: stop it, and
    // keep the confirmed row over any list fetched before the save lands.
    const row = confirmedPreview(e, input);
    void qc.cancelQueries({ queryKey: keys.expenses(tripId) });
    qc.setQueryData<Expense[]>(keys.expenses(tripId), (list) => list?.map((x) => (x.id === e.id ? row : x)));
    learnMerchantCategory(e.merchant, input.category_id, categories);
    const queue = () =>
      useOutbox.getState().queueUpdate({ expenseId: e.id, expectedVersion: e.version, tripId, createdBy: userId ?? '', queuedAt: new Date().toISOString(), payload: input });
    if (!onlineManager.isOnline()) return queue();
    confirming.set(e.id, { version: e.version, row });
    // A conflict with this user's own earlier change is sent again from the server's version
    void saveOwnLatest(input as Record<string, unknown>, e.id, e.version, userId)
      .then((res) => {
        if ('error' in res) {
          if (res.error === 'network') queue();
          return;
        }
        // The saved version, so an edit or delete right after Approve isn't refused as a conflict
        qc.setQueryData<Expense[]>(keys.expenses(tripId), (list) => list?.map((x) => (x.id === e.id ? { ...x, version: res.version } : x)));
      })
      .then(() => {
        // Queued offline: the outbox shows it from here; refused: the pending row comes back
        confirming.delete(e.id);
        return qc.invalidateQueries({ queryKey: keys.expenses(tripId) });
      });
  };
}
