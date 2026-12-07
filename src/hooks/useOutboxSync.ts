import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { keys } from '@/api/queries';
import { logError } from '@/lib/log';
import {
  applyBudgetChanges,
  applyCategoryChanges,
  applyMemberChanges,
  applyTripChanges,
  isExpenseItem,
} from '@/lib/pendingChanges';
import { applyChecklistChanges } from '@/lib/checklist';
import { deleteLatest, saveOwnLatest } from '@/lib/expenseVersion';
import { errorCode, supabase } from '@/lib/supabase';
import { setInFlight, useOutbox, useSyncFlash, type ChangeItem, type CreateItem, type NewTripItem, type OutboxItem, type UpdateItem } from '@/store/outbox';
import type { Budget, Category, ChecklistItem, Member, Trip } from '@/types/db';
import { useIsDemo } from '@/store/prefs';

/** Browser connectivity (React Query tracks the online/offline events). */
export function useOnline() {
  return useSyncExternalStore(
    (cb) => onlineManager.subscribe(cb),
    () => onlineManager.isOnline(),
    () => true,
  );
}

/** Sends one queued change; resolves to an error code, or null when the server has it. */
async function send(item: OutboxItem): Promise<string | null> {
  // Sent again from the current version if it changed meanwhile; already gone counts as done
  if (item.kind === 'delete') return deleteLatest(item.expenseId, item.expectedVersion);
  if (item.kind === 'restore') {
    const { error } = await supabase.rpc('restore_expense', { p_id: item.expenseId });
    if (!error) return null;
    const code = errorCode(error);
    // Gone for good (over 30 days) or not visible: nothing left to do
    return code === 'not_found' ? null : code;
  }
  if (item.kind === 'newTrip') {
    const { trip, member } = item;
    const { error } = await supabase.rpc('create_trip', {
      p_name: trip.name,
      p_member_name: member.display_name,
      p_start_date: trip.start_date,
      p_end_date: trip.end_date,
      p_default_currency: trip.default_currency,
      p_timezone: trip.timezone,
      p_color: member.color,
      p_trip_id: trip.id,
      p_member_id: member.id,
    });
    return error ? errorCode(error) : null;
  }
  if (item.kind === 'update') {
    const { version: _v, ...payload } = item.payload;
    // A conflict with this user's own earlier change (e.g. an Approve) is sent again from the server's version
    const res = await saveOwnLatest(payload, item.expenseId, item.expectedVersion, item.createdBy);
    if (!('error' in res)) return null;
    // Deleted meanwhile: the edit has nothing left to change
    return res.error === 'not_found' ? null : res.error;
  }
  if (!isExpenseItem(item)) return sendChange(item as ChangeItem);
  return sendCreate(item as CreateItem);
}

/**
 * Sends a new expense, then hands the server's copy to settleCreate, which
 * applies whatever happened to it on the phone meanwhile (deleted or changed
 * while it was on its way). A new expense deleted on the phone while it was
 * being sent, and not sent since (the app was closed): looked up by its client
 * id, so its server copy is deleted too, or nothing is left to do.
 */
async function sendCreate(item: CreateItem): Promise<string | null> {
  let row: { id: string; version: number } | null;
  if (item.cancelled) {
    const { data, error } = await supabase.from('expenses').select('id, version').eq('client_id', item.clientId).maybeSingle();
    if (error) return errorCode(error);
    row = data as typeof row;
  } else {
    const { data, error } = await supabase.rpc('save_expense', { p_expense: item.payload, p_expected_version: null });
    if (error) return errorCode(error);
    row = data as typeof row;
  }
  if (row) useOutbox.getState().settleCreate(item.clientId, item.queuedAt, row);
  else useOutbox.getState().remove(item.clientId);
  return null;
}

const isCreate = (item: OutboxItem): item is CreateItem => !item.kind || item.kind === 'create';

/** Sends a queued change to the trip's settings (see lib/pendingChanges). */
async function sendChange(item: ChangeItem): Promise<string | null> {
  const fail = (error: unknown) => (error ? errorCode(error) : null);
  switch (item.kind) {
    case 'checklist': {
      const table = supabase.from('trip_checklist_items');
      // Added and removed before it was sent: nothing to send
      if (item.remove) return item.create ? null : fail((await table.delete().eq('id', item.itemId)).error);
      if (item.create) {
        const { error } = await table.insert({
          id: item.itemId,
          trip_id: item.tripId,
          list_type: item.listType,
          title: item.fields.title ?? '',
          is_checked: item.fields.is_checked ?? false,
          sort_order: item.fields.sort_order ?? 0,
        });
        // 23505: already there (sent before, the answer was lost): send the latest values as an edit
        if (!error) return null;
        if ((error as { code?: string }).code !== '23505') return errorCode(error);
      }
      // Removed meanwhile by someone else on the trip: no row changes, nothing left to do
      return fail((await table.update({ ...item.fields, updated_at: new Date().toISOString() }).eq('id', item.itemId)).error);
    }
    case 'trip':
      return fail((await supabase.from('trips').update(item.patch).eq('id', item.tripId).select('id').single()).error);
    case 'member':
      return fail((await supabase.from('trip_members').update(item.patch).eq('id', item.memberId).select('id').single()).error);
    case 'category':
      // Added offline: created with the id the screens already use (sending it again is harmless)
      if (item.create)
        return fail(
          (await supabase.from('expense_categories').upsert({ id: item.categoryId, trip_id: item.tripId, sort_order: 500, ...item.fields }, { onConflict: 'id' })).error,
        );
      return fail((await supabase.from('expense_categories').update(item.fields).eq('id', item.categoryId).select('id').single()).error);
    case 'override': {
      if (item.reset) {
        const { error } = await supabase.from('category_overrides').delete().eq('trip_id', item.tripId).eq('category_id', item.categoryId);
        if (error) return errorCode(error);
      }
      if (!Object.keys(item.fields).length) return null;
      return fail((await supabase.from('category_overrides').upsert({ trip_id: item.tripId, category_id: item.categoryId, ...item.fields })).error);
    }
    case 'budget': {
      let q = supabase.from('budgets').select('id').eq('trip_id', item.tripId).eq('scope', item.scope);
      q = item.categoryId ? q.eq('category_id', item.categoryId) : q.is('category_id', null);
      q = item.memberId ? q.eq('member_id', item.memberId) : q.is('member_id', null);
      const found = await q.maybeSingle();
      if (found.error) return errorCode(found.error);
      const existing = found.data as { id: string } | null;
      if (item.amount == null) return existing ? fail((await supabase.from('budgets').delete().eq('id', existing.id)).error) : null;
      if (existing) return fail((await supabase.from('budgets').update({ amount_ils_minor: item.amount }).eq('id', existing.id)).error);
      return fail(
        (
          await supabase
            .from('budgets')
            .insert({ trip_id: item.tripId, scope: item.scope, amount_ils_minor: item.amount, category_id: item.categoryId, member_id: item.memberId })
        ).error,
      );
    }
  }
}

/** Once the server has a settings change: put it into the saved copy too, so the screen doesn't flick back until the next reload. */
function keepInCache(qc: ReturnType<typeof useQueryClient>, item: ChangeItem | NewTripItem) {
  // A new trip stays listed (and keeps its owner) until the reload brings the server's copy
  if (item.kind === 'newTrip') {
    qc.setQueryData<Trip[]>(keys.trips, (list) => (list?.some((t) => t.id === item.tripId) ? list : [item.trip, ...(list ?? [])]));
    qc.setQueryData<Member[]>(keys.members(item.tripId), (list) => (list?.some((m) => m.id === item.member.id) ? list : [item.member, ...(list ?? [])]));
  } else if (item.kind === 'trip') qc.setQueryData<Trip[]>(keys.trips, (list) => list && applyTripChanges(list, [item]));
  else if (item.kind === 'member') qc.setQueryData<Member[]>(keys.members(item.tripId), (list) => list && applyMemberChanges(list, [item]));
  else if (item.kind === 'budget') qc.setQueryData<Budget[]>(keys.budgets(item.tripId), (list) => list && applyBudgetChanges(list, [item], item.tripId));
  else if (item.kind === 'checklist') qc.setQueryData<ChecklistItem[]>(keys.checklist(item.tripId), (list) => list && applyChecklistChanges(list, [item], item.tripId));
  else qc.setQueryData<Category[]>(keys.categories(item.tripId), (list) => list && applyCategoryChanges(list, [item], item.tripId));
}

/** What to reload after a sync, by the kinds of change sent. */
function keysFor(item: OutboxItem) {
  if (item.kind === 'delete' || item.kind === 'restore') return [keys.expenses(item.tripId), keys.deleted(item.tripId)];
  if (isExpenseItem(item)) return [keys.expenses(item.tripId)];
  if (item.kind === 'newTrip') return [keys.trips, keys.members(item.tripId), keys.budgets(item.tripId), keys.categories(item.tripId)];
  if (item.kind === 'trip') return [keys.trips];
  if (item.kind === 'member') return [keys.members(item.tripId)];
  if (item.kind === 'budget') return [keys.budgets(item.tripId)];
  if (item.kind === 'checklist') return [keys.checklist(item.tripId)];
  return [keys.categories(item.tripId)];
}

/**
 * Sends queued offline changes (new expenses, edits, deletes), oldest first,
 * whenever the server is reachable: on launch, when the connection returns,
 * when the app comes to the front, and every 20 seconds while anything is
 * waiting. Stops at the first network error. A change the server refuses
 * (e.g. the partner edited the same expense meanwhile) is kept, marked, for
 * the user to look at. After a sync, the trip's data is reloaded and
 * "all synced" shows briefly.
 */
export function useOutboxSync() {
  const qc = useQueryClient();
  const online = useOnline();
  const demo = useIsDemo();
  // Changes whenever something is queued or replaced (a delete replacing an edit keeps the count)
  const queued = useOutbox((s) => (demo ? '' : s.items.filter((i) => !i.error).map((i) => `${i.clientId}@${i.queuedAt}`).join('|')));
  const waiting = queued ? 1 : 0;
  const running = useRef(false);

  // Something was queued while a sync was running: run again right after it
  const again = useRef(false);
  const flush = useCallback(async (): Promise<void> => {
    if (!onlineManager.isOnline()) return;
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    // Query keys to reload afterwards (one entry per key)
    const touched = new Map<string, readonly unknown[]>();
    const touch = (item: OutboxItem) => keysFor(item).forEach((k) => touched.set(JSON.stringify(k), k));
    try {
      const queue = useOutbox.getState().items.filter((i) => !i.error);
      for (const first of queue) {
        // The latest copy: it may have been changed, merged or dropped since this pass started
        const item = useOutbox.getState().items.find((i) => i.clientId === first.clientId);
        if (!item || item.error) continue;
        let code: string | null;
        setInFlight(item.clientId, true);
        try {
          code = await send(item);
        } catch (e) {
          // Unexpected (not a server answer): kept as it is and tried again on the next pass
          logError(e, 'outbox.send', { kind: item.kind ?? 'create' });
          break;
        } finally {
          setInFlight(item.clientId, false);
        }
        if (code === 'network') break;
        touch(item);
        if (code === null) {
          if (!isExpenseItem(item)) keepInCache(qc, item as ChangeItem | NewTripItem);
          // A new expense is settled by sendCreate. Anything else: done, unless it
          // was changed again while it was being sent (that change still has to go)
          if (!isCreate(item)) useOutbox.getState().remove(item.clientId, item.queuedAt);
          continue;
        }
        // Deleted on the phone and refused by the server: nothing left to keep
        if (isCreate(item) && item.cancelled) {
          useOutbox.getState().remove(item.clientId);
          continue;
        }
        // An automatic fix the server refused (changed meanwhile): dropped, the next pass redoes it on fresh data
        if (item.kind === 'update' && (item as UpdateItem).auto) {
          useOutbox.getState().remove(item.clientId, item.queuedAt);
          continue;
        }
        // A new trip is never dropped: it stays (marked) with everything added to it
        if (isExpenseItem(item) || item.kind === 'newTrip') useOutbox.getState().fail(item.clientId, code);
        else {
          // A settings change the server refuses (the trip was deleted, or you were removed
          // from it) can't be fixed by hand: drop it; the reload shows what the trip has
          logError(new Error(code), 'outbox.change', { kind: item.kind });
          useOutbox.getState().remove(item.clientId, item.queuedAt);
        }
      }
    } finally {
      running.current = false;
      if (again.current) {
        again.current = false;
        setTimeout(() => void flushRef.current(), 0);
      }
      await Promise.all([...touched.values()].map((queryKey) => qc.invalidateQueries({ queryKey })));
      if (touched.size && useOutbox.getState().items.length === 0) useSyncFlash.getState().flash();
    }
  }, [qc]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // Once per launch: edits and deletes refused before are tried again (a conflict
  // with the user's own change, e.g. right after Approve, now goes through)
  useEffect(() => {
    if (demo) return;
    const retry = () => useOutbox.getState().retryRefused();
    // The saved queue may still be loading from storage
    if (useOutbox.persist.hasHydrated()) retry();
    else return useOutbox.persist.onFinishHydration(retry);
  }, [demo]);

  useEffect(() => {
    if (online && queued) flush();
  }, [online, queued, flush]);

  // Back online after being offline: send the queue, reload what's on screen,
  // then say "all synced" for a moment
  const wasOffline = useRef(!onlineManager.isOnline());
  useEffect(() => {
    if (demo) return;
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    (async () => {
      await flush();
      await qc.refetchQueries({ type: 'active' }, { cancelRefetch: false }).catch(() => {});
      const left = useOutbox.getState().items.filter((i) => !i.error).length;
      if (onlineManager.isOnline() && left === 0) useSyncFlash.getState().flash();
    })();
  }, [online, demo, flush, qc]);

  useEffect(() => {
    if (waiting === 0) return;
    const timer = setInterval(flush, 20_000);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && flush());
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [waiting, flush]);
}
