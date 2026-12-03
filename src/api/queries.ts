import { legacyPaymentMethods, type PaymentEntry } from '@/lib/payments';
import type { FieldSources } from '@/lib/voice';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { registerCurrencies, type Currency } from '@/lib/currencies';
import { mergeCategories } from '@/lib/categories';
import { layoutSyncAction, sameOrder } from '@/lib/homeLayout';
import { shrinkForUpload } from '@/lib/image';
import { cacheReceiptBody, cacheReceiptFromUrl, cachedReceiptUrl } from '@/lib/receiptCache';
import { displayMemberName, displayTripName } from '@/lib/defaultNames';
import { errorCode, supabase } from '@/lib/supabase';
import { useIsDemo, usePrefs } from '@/store/prefs';
import type { Booking } from '@/lib/booking';
import type { Budget, Category, CategoryOverride, Expense, ExpenseSource, Member, RatesSnapshot, Trip } from '@/types/db';
import * as Crypto from 'expo-crypto';
import {
  applyBudgetChanges,
  applyCategoryChanges,
  applyMemberChanges,
  applyNewTripMembers,
  applyTripChanges,
  budgetChangeKey,
  builtInsForNewTrip,
  categoryChangeKey,
  memberChangeKey,
  overrideChangeKey,
  tripChangeKey,
} from '@/lib/pendingChanges';
import { newTripKey, useOutbox, type ChangeItem, type TripPatch } from '@/store/outbox';
import { useUserId } from '@/providers/AuthProvider';

export const keys = {
  trips: ['trips'] as const,
  members: (t: string) => ['members', t] as const,
  categories: (t: string) => ['categories', t] as const,
  expenses: (t: string) => ['expenses', t] as const,
  deleted: (t: string) => ['deleted-expenses', t] as const,
  budgets: (t: string) => ['budgets', t] as const,
  checklist: (t: string) => ['checklist', t] as const,
  invite: (t: string) => ['invite', t] as const,
  currencies: ['currencies'] as const,
  rates: (d: string) => ['rates', d] as const,
  userPrefs: ['user-preferences'] as const,
};

function unwrap<T>({ data, error }: { data: T | null; error: unknown }): T {
  if (error) throw error;
  return data as T;
}

// ---------------------------------------------------------------- trips

export function useTrips(enabled = true) {
  const demo = useIsDemo();
  const { t, i18n } = useTranslation();
  // Re-created when the language changes so placeholder names follow it
  // Changes queued on this device (offline or still being sent) show at once
  const changes = useOutbox((s) => s.items);
  const select = useCallback(
    (list: Trip[]) => applyTripChanges(list, changes).map((tr) => ({ ...tr, name: displayTripName(tr.name, t) })),
    [t, i18n.language, changes],
  );
  return useQuery({
    queryKey: keys.trips,
    enabled: enabled && !demo,
    queryFn: async () => unwrap(await supabase.from('trips').select('*').order('created_at', { ascending: false })) as Trip[],
    select,
  });
}

/** The trip the app is showing: the remembered one if still accessible, else the newest. */
export function useActiveTrip() {
  const trips = useTrips();
  const activeId = usePrefs((s) => s.activeTripId);
  const trip = useMemo(() => {
    const list = trips.data ?? [];
    return list.find((t) => t.id === activeId) ?? list[0] ?? null;
  }, [trips.data, activeId]);
  return { ...trips, trip };
}

export type NewTripInput = {
  name: string;
  memberName: string;
  startDate: string | null;
  endDate: string | null;
  defaultCurrency: string;
  timezone: string;
  totalBudgetMinor: number | null;
  dailyBudgetMinor: number | null;
  color: string;
};

/**
 * Creates a trip, with or without a connection. The ids are made on this
 * device, so the trip opens at once (owner, built-in categories, budgets) and
 * anything added to it is queued after it; the outbox sends it right away when
 * online, otherwise as soon as the connection returns (create_trip, 0030: a
 * resend returns the same trip).
 */
export function useCreateTrip() {
  const qc = useQueryClient();
  const userId = useUserId();
  const setActive = usePrefs((s) => s.setActiveTrip);
  return useMutation({
    mutationFn: async (p: NewTripInput) => {
      if (usePrefs.getState().demo) throw new Error('demo_readonly');
      if (!userId) throw new Error('not_authenticated');
      const now = new Date().toISOString();
      const tripId = Crypto.randomUUID();
      const trip: Trip = {
        id: tripId,
        name: p.name,
        start_date: p.startDate,
        end_date: p.endDate,
        home_currency: 'ILS',
        default_currency: p.defaultCurrency,
        timezone: p.timezone,
        shared: false,
        created_by: userId,
        created_at: now,
        theme_color: null,
        cover_path: null,
        category_order: null,
        payment_methods: [],
        payment_config: null,
        card_fx_fee_pct: null,
      };
      const member: Member = { id: Crypto.randomUUID(), trip_id: tripId, user_id: userId, display_name: p.memberName, color: p.color, role: 'owner', joined_at: now };
      // What the trip's screens read, so they open without waiting for the server
      const builtIns = builtInsForNewTrip(qc.getQueriesData<Category[]>({ queryKey: ['categories'] }).map(([, d]) => d));
      if (builtIns.length) qc.setQueryData(keys.categories(tripId), builtIns);
      qc.setQueryData(keys.members(tripId), [member]);
      qc.setQueryData(keys.expenses(tripId), []);
      qc.setQueryData(keys.budgets(tripId), []);
      qc.setQueryData(keys.checklist(tripId), []);
      qc.setQueryData<Trip[]>(keys.trips, (list) => [trip, ...(list ?? []).filter((t) => t.id !== tripId)]);
      const outbox = useOutbox.getState();
      outbox.add({ kind: 'newTrip', clientId: newTripKey(tripId), tripId, createdBy: userId, queuedAt: now, trip, member });
      // Budgets go after the trip, like any budget set offline
      for (const [scope, amount] of [['total', p.totalBudgetMinor], ['daily', p.dailyBudgetMinor]] as const) {
        if (amount == null) continue;
        outbox.queueChange({ kind: 'budget', clientId: budgetChangeKey(tripId, scope, null, null), tripId, createdBy: userId, queuedAt: now, scope, categoryId: null, memberId: null, amount });
      }
      setActive(tripId);
      return tripId;
    },
  });
}

export function useJoinTrip() {
  const qc = useQueryClient();
  const setActive = usePrefs((s) => s.setActiveTrip);
  return useMutation({
    mutationFn: async (p: { code: string; memberName: string; color: string }) =>
      unwrap(await supabase.rpc('join_trip', { p_code: p.code, p_member_name: p.memberName, p_color: p.color })) as string,
    onSuccess: async (tripId) => {
      setActive(tripId);
      // Everything, not just the trip list: a partner who was removed and is joining
      // again may still hold the empty results cached while they were locked out
      await qc.invalidateQueries();
    },
  });
}

export function useInviteCode(tripId: string | undefined) {
  const demo = useIsDemo();
  return useQuery({
    queryKey: keys.invite(tripId ?? ''),
    enabled: !!tripId && !demo,
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase.rpc('create_invite', { p_trip_id: tripId })) as string,
  });
}

// ---------------------------------------------------------------- members & categories

export function useMembers(tripId: string | undefined) {
  const demo = useIsDemo();
  const { t, i18n } = useTranslation();
  const changes = useOutbox((s) => s.items);
  const select = useCallback(
    (list: Member[]) =>
      applyMemberChanges(applyNewTripMembers(list, changes, tripId ?? ''), changes).map((m) => ({ ...m, display_name: displayMemberName(m.display_name, t) })),
    [t, i18n.language, changes, tripId],
  );
  return useQuery({
    queryKey: keys.members(tripId ?? ''),
    enabled: !!tripId && !demo,
    queryFn: async () =>
      unwrap(await supabase.from('trip_members').select('*').eq('trip_id', tripId!).order('joined_at')) as Member[],
    select,
  });
}

/** In-app feedback: write-only for the app; the sender is set by the server. */
export function useSendFeedback() {
  return useMutation({
    mutationFn: async (p: { tripId?: string | null; message: string; lang: string; appVersion?: string | null }) =>
      unwrap(
        await supabase
          .from('app_feedback')
          .insert({ trip_id: p.tripId ?? null, message: p.message.trim(), lang: p.lang, app_version: p.appVersion ?? null }),
      ),
  });
}

/** True only the first time for this account (any device): the feedback panel may open by itself. */
export async function claimFeedbackPrompt() {
  return !!unwrap(await supabase.rpc('claim_feedback_prompt'));
}

/** Trip creator only (checked by the server): the partner loses access; their history stays. */
/** The storage folders that hold a trip's pictures (one folder per trip in each). */
const TRIP_PHOTO_BUCKETS = ['receipts', 'trip-covers', 'member-photos'] as const;

/**
 * Deletes a trip (its creator only): first its pictures in storage, while
 * the user is still a member and allowed to remove them, then the trip itself
 * with everything in it (delete_trip, 0018). Needs a connection.
 */
async function deleteTripEverywhere(tripId: string) {
  for (const bucket of TRIP_PHOTO_BUCKETS) {
    for (;;) {
      const { data, error } = await supabase.storage.from(bucket).list(tripId, { limit: 100 });
      if (error) throw error;
      const files = (data ?? []).filter((f) => f.name && f.id);
      if (!files.length) break;
      const { error: removeError } = await supabase.storage.from(bucket).remove(files.map((f) => `${tripId}/${f.name}`));
      if (removeError) throw removeError;
      if (files.length < 100) break;
    }
  }
  unwrap(await supabase.rpc('delete_trip', { p_trip_id: tripId }));
}

export function useDeleteTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['delete-trip'],
    // Never queued offline: it removes data for everyone in the trip
    networkMode: 'always',
    mutationFn: deleteTripEverywhere,
    onSuccess: (_data, tripId) => {
      // Forget the trip on this device: its data, its queued changes, and (if it was open) switch to another one
      const left = (qc.getQueryData<Trip[]>(keys.trips) ?? []).filter((tr) => tr.id !== tripId);
      qc.setQueryData(keys.trips, left);
      qc.removeQueries({ predicate: (q) => q.queryKey.includes(tripId) });
      useOutbox.setState((s) => ({ items: s.items.filter((i) => i.tripId !== tripId) }));
      if (usePrefs.getState().activeTripId === tripId) usePrefs.getState().setActiveTrip(left[0]?.id ?? null);
      void qc.invalidateQueries({ queryKey: keys.trips });
    },
  });
}

export function useRemoveMember(tripId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (memberId: string) => unwrap(await supabase.rpc('remove_trip_member', { p_member_id: memberId })),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.members(tripId) }),
  });
}

export function useCategories(tripId: string | undefined) {
  const demo = useIsDemo();
  const changes = useOutbox((s) => s.items);
  const select = useCallback((list: Category[]) => applyCategoryChanges(list, changes, tripId ?? ''), [changes, tripId]);
  return useQuery({
    select,
    queryKey: keys.categories(tripId ?? ''),
    enabled: !!tripId && !demo,
    staleTime: 10 * 60_000,
    // All categories, including hidden and deleted ones, so past expenses still
    // show theirs; pickers filter with isSelectable
    queryFn: async () => {
      const [cats, overrides] = await Promise.all([
        supabase.from('expense_categories').select('*').or(`trip_id.is.null,trip_id.eq.${tripId}`).order('sort_order').order('created_at'),
        supabase.from('category_overrides').select('*').eq('trip_id', tripId!),
      ]);
      return mergeCategories(unwrap(cats) as Category[], unwrap(overrides) as CategoryOverride[]);
    },
  });
}

// ---------------------------------------------------------------- settings changes (work offline)

type CategoryFields = { name: string; icon: string; color: string; image: string | null };

/**
 * Changes to a trip's settings: details, colour, category order, own payment
 * methods, categories (add, edit, hide or delete, restore, reset), the trip
 * budget and your own name or colour. Each one shows at once and is queued on
 * this device; it is sent right away when there is a connection, otherwise as
 * soon as there is one (also after a restart). See lib/pendingChanges.
 * The guest demo can't change anything (callers show the sign-up prompt).
 */
export function useTripChanges(tripId: string) {
  return useMemo(() => {
    const queue = (item: ChangeItem) => {
      if (!tripId || usePrefs.getState().demo) return false;
      useOutbox.getState().queueChange(item);
      return true;
    };
    const base = () => ({ tripId, createdBy: '', queuedAt: new Date().toISOString() });
    const updateTrip = (patch: TripPatch) => queue({ ...base(), kind: 'trip', clientId: tripChangeKey(tripId), patch });
    const category = (categoryId: string, fields: Extract<ChangeItem, { kind: 'category' }>['fields'], create = false) =>
      queue({ ...base(), kind: 'category', clientId: categoryChangeKey(categoryId), categoryId, create, fields });
    const override = (categoryId: string, fields: Extract<ChangeItem, { kind: 'override' }>['fields'], reset = false) =>
      queue({ ...base(), kind: 'override', clientId: overrideChangeKey(tripId, categoryId), categoryId, reset, fields });
    return {
      updateTrip,
      setCategoryOrder: (order: string[] | null) => updateTrip({ category_order: order }),
      setPaymentMethods: (methods: string[]) => updateTrip({ payment_methods: methods }),
      /** The trip's payment methods (order, names, icons, currencies, deleted); older app versions get the own ones' names. */
      setPaymentConfig: (entries: PaymentEntry[]) => updateTrip({ payment_config: entries, payment_methods: legacyPaymentMethods(entries) }),
      /** Adds one of the trip's own categories; returns its id (usable at once, also offline). */
      addCategory: (fields: CategoryFields) => {
        const id = Crypto.randomUUID();
        return category(id, { ...fields, archived: false }, true) ? id : null;
      },
      /** Custom categories change in place; built-ins through this trip's override. */
      updateCategory: (cat: Category, fields: CategoryFields) => (cat.trip_id ? category(cat.id, fields) : override(cat.id, { ...fields, hidden: false })),
      /** Hide (built-in) or delete (custom, kept for past expenses) a category, or bring it back. */
      setCategoryHidden: (cat: Category, hidden: boolean) => (cat.trip_id ? category(cat.id, { archived: hidden }) : override(cat.id, { hidden })),
      /** Undo all of this trip's edits to a built-in category. */
      resetCategory: (categoryId: string) => override(categoryId, {}, true),
      /**
       * Categories as they come with the app: every built-in back to its default
       * (shown again if hidden), the trip's own ones out of the list (to Hidden,
       * where each can be restored; past expenses keep them), default order.
       */
      resetAllCategories: (all: Category[]) => {
        if (!tripId || usePrefs.getState().demo) return false;
        for (const cat of all) {
          if (cat.trip_id) {
            if (!cat.archived) category(cat.id, { archived: true });
          } else if (cat.edited || cat.hidden) override(cat.id, {}, true);
        }
        updateTrip({ category_order: null });
        return true;
      },
      /** A budget in shekel minor units; null removes it. */
      setBudget: (scope: Budget['scope'], amount: number | null, categoryId: string | null = null, memberId: string | null = null) =>
        queue({ ...base(), kind: 'budget', clientId: budgetChangeKey(tripId, scope, categoryId, memberId), scope, categoryId, memberId, amount }),
      /** Your own name or colour in the trip. */
      updateMyMember: (memberId: string, patch: { display_name?: string; color?: string; card_fx_fee_pct?: number | null }) =>
        queue({ ...base(), kind: 'member', clientId: memberChangeKey(memberId), memberId, patch }),
    };
  }, [tripId]);
}

// ---------------------------------------------------------------- expenses

export function useExpenses(tripId: string | undefined) {
  const demo = useIsDemo();
  return useQuery({
    queryKey: keys.expenses(tripId ?? ''),
    enabled: !!tripId && !demo,
    queryFn: async () =>
      unwrap(
        await supabase
          .from('expenses')
          .select('*, expense_splits(*)')
          .eq('trip_id', tripId!)
          .is('deleted_at', null)
          .order('occurred_at', { ascending: false }),
      ) as Expense[],
  });
}

export type SaveExpenseInput = {
  id?: string;
  /** Set on new expenses; lets an offline retry return the saved row instead of duplicating it. */
  client_id?: string;
  version?: number;
  trip_id: string;
  kind?: 'expense' | 'settlement';
  paid_by_member_id: string | null;
  amount_minor: number;
  currency: string;
  fx_rate: string;
  fx_source: string;
  fx_rate_date: string | null;
  fx_fetched_at: string | null;
  fx_is_manual: boolean;
  category_id: string | null;
  description: string;
  notes: string | null;
  occurred_at: string;
  receipt_path: string | null;
  payment_method: string | null;
  split_type: string;
  splits: { member_id: string; value?: number }[];
  /** Card foreign-transaction fee included in the home amount (0019) */
  fx_fee_pct?: number;
  tax_free?: boolean;
  vat_country?: string | null;
  /** 0024: sent only when set */
  source?: ExpenseSource;
  merchant?: string | null;
  review_status?: 'confirmed' | 'pending_review';
  billed_ils_minor?: number | null;
  booking_details?: Booking | null;
  /** 0027: where each field of a voice expense came from; `country: 'manual'` = country chosen by hand */
  field_sources?: FieldSources | Record<string, string> | null;
  /** 0028: where it was added (sent only when known) */
  lat?: number | null;
  lng?: number | null;
  location_name?: string | null;
};

export function useSaveExpense(tripId: string) {
  const qc = useQueryClient();
  return useMutation({
    // Fail fast when offline so the form can queue the expense instead of waiting
    networkMode: 'always',
    mutationFn: async ({ version, ...expense }: SaveExpenseInput) =>
      unwrap(await supabase.rpc('save_expense', { p_expense: expense, p_expected_version: version ?? null })) as Expense,
    onSettled: () => qc.invalidateQueries({ queryKey: keys.expenses(tripId) }),
  });
}

export function useDeleteExpense(tripId: string) {
  const qc = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: async (p: { id: string; version: number }) =>
      unwrap(await supabase.rpc('delete_expense', { p_id: p.id, p_expected_version: p.version })),
    onMutate: async (p) => {
      // Remove from the list immediately; restored on error
      await qc.cancelQueries({ queryKey: keys.expenses(tripId) });
      const prev = qc.getQueryData<Expense[]>(keys.expenses(tripId));
      qc.setQueryData<Expense[]>(keys.expenses(tripId), (list) => list?.filter((e) => e.id !== p.id));
      return { prev };
    },
    onError: (_e, _p, ctx) => ctx?.prev && qc.setQueryData(keys.expenses(tripId), ctx.prev),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.expenses(tripId) }),
  });
}

/** Days a deleted expense can still be restored (the server removes it after that). */
export const RESTORE_DAYS = 30;

/** The trip's expenses deleted in the last 30 days, newest first (Recently deleted). */
export function useDeletedExpenses(tripId: string | undefined) {
  const demo = useIsDemo();
  return useQuery({
    queryKey: keys.deleted(tripId ?? ''),
    enabled: !!tripId && !demo,
    queryFn: async () =>
      unwrap(
        await supabase
          .from('expenses')
          .select('*, expense_splits(*)')
          .eq('trip_id', tripId!)
          .not('deleted_at', 'is', null)
          .gte('deleted_at', new Date(Date.now() - RESTORE_DAYS * 86_400_000).toISOString())
          .order('deleted_at', { ascending: false }),
      ) as Expense[],
  });
}

/** Restore: back in the lists at once; queued while offline (sent when the connection returns). */
export function useRestoreExpense(tripId: string) {
  const qc = useQueryClient();
  return (e: Expense) => {
    // Out of Recently deleted now
    qc.setQueryData<Expense[]>(keys.deleted(tripId), (list) => list?.filter((x) => x.id !== e.id));
    const queue = () =>
      useOutbox.getState().queueRestore({ expenseId: e.id, tripId, createdBy: '', queuedAt: new Date().toISOString(), snapshot: { ...e, deleted_at: null } });
    if (!onlineManager.isOnline()) return queue();
    // Shown in the lists while the server is asked
    qc.setQueryData<Expense[]>(keys.expenses(tripId), (list) => (list && !list.some((x) => x.id === e.id) ? [{ ...e, deleted_at: null }, ...list] : list));
    supabase
      .rpc('restore_expense', { p_id: e.id })
      .then(({ error }) => {
        if (error && errorCode(error) !== 'not_found') queue();
      })
      .then(() => {
        qc.invalidateQueries({ queryKey: keys.expenses(tripId) });
        qc.invalidateQueries({ queryKey: keys.deleted(tripId) });
      });
  };
}

export async function uploadReceipt(tripId: string, uri: string, mime = 'image/jpeg') {
  const ext = mime.split('/')[1] ?? 'jpg';
  const path = `${tripId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const body = await (await fetch(uri)).arrayBuffer();
  unwrap(await supabase.storage.from('receipts').upload(path, body, { contentType: mime }));
  void cacheReceiptBody(path, body, mime);
  return path;
}

/** Uploads a picture already in memory (a Smart import screenshot) as a receipt. Returns its path. */
export async function uploadReceiptBlob(tripId: string, blob: Blob) {
  const mime = blob.type || 'image/jpeg';
  const ext = mime.split('/')[1] ?? 'jpg';
  const path = `${tripId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  unwrap(await supabase.storage.from('receipts').upload(path, await blob.arrayBuffer(), { contentType: mime }));
  void cacheReceiptBody(path, blob, mime);
  return path;
}

/** Uploads a new cover photo for the trip and removes the previous one. Returns the new path. */
export async function uploadTripCover(tripId: string, uri: string, previous?: string | null) {
  const { body, mime } = await shrinkForUpload(uri);
  // A new name each time, so phones never show a cached old photo
  const path = `${tripId}/cover-${Date.now()}.jpg`;
  unwrap(await supabase.storage.from('trip-covers').upload(path, body, { contentType: mime }));
  unwrap(await supabase.from('trips').update({ cover_path: path }).eq('id', tripId).select().single());
  if (previous) await supabase.storage.from('trip-covers').remove([previous]);
  return path;
}

export async function removeTripCover(tripId: string, previous: string) {
  unwrap(await supabase.from('trips').update({ cover_path: null }).eq('id', tripId).select().single());
  await supabase.storage.from('trip-covers').remove([previous]);
}

export function useTripCoverUrl(path: string | null | undefined) {
  const demo = useIsDemo();
  return useQuery({
    queryKey: ['trip-cover', path],
    enabled: !!path && !demo,
    staleTime: 50 * 60_000,
    queryFn: async () => unwrap(await supabase.storage.from('trip-covers').createSignedUrl(path!, 3600)).signedUrl,
  });
}

/** Your own photo on this trip (shrunk first); replaces and deletes the previous one. */
export async function uploadMemberPhoto(tripId: string, memberId: string, uri: string, previous?: string | null) {
  const { body, mime } = await shrinkForUpload(uri);
  const path = `${tripId}/${memberId}-${Date.now()}.jpg`;
  unwrap(await supabase.storage.from('member-photos').upload(path, body, { contentType: mime }));
  unwrap(await supabase.from('trip_members').update({ photo_path: path }).eq('id', memberId).select().single());
  if (previous) await supabase.storage.from('member-photos').remove([previous]);
  return path;
}

export async function removeMemberPhoto(memberId: string, previous: string) {
  unwrap(await supabase.from('trip_members').update({ photo_path: null }).eq('id', memberId).select().single());
  await supabase.storage.from('member-photos').remove([previous]);
}

export function useMemberPhotoUrl(path: string | null | undefined) {
  const demo = useIsDemo();
  return useQuery({
    queryKey: ['member-photo', path],
    enabled: !!path && !demo,
    staleTime: 50 * 60_000,
    queryFn: async () => unwrap(await supabase.storage.from('member-photos').createSignedUrl(path!, 3600)).signedUrl,
  });
}

export function useReceiptUrl(path: string | null | undefined) {
  const demo = useIsDemo();
  return useQuery({
    queryKey: ['receipt', path],
    enabled: !!path && !demo,
    staleTime: 50 * 60_000,
    queryFn: async () => unwrap(await supabase.storage.from('receipts').createSignedUrl(path!, 3600)).signedUrl,
  });
}

/**
 * The receipt to show: the copy kept on this device when there is one (opens
 * offline), else the server's link, which is then kept for next time.
 */
export function useReceiptSrc(path: string | null | undefined) {
  const [local, setLocal] = useState<{ path: string; url: string | null } | null>(null);
  const known = !!path && local?.path === path;
  useEffect(() => {
    if (!path) return;
    let live = true;
    cachedReceiptUrl(path).then((url) => live && setLocal({ path, url }));
    return () => {
      live = false;
    };
  }, [path]);
  const remote = useReceiptUrl(path && known && !local?.url ? path : null);
  useEffect(() => {
    if (path && remote.data) void cacheReceiptFromUrl(path, remote.data);
  }, [path, remote.data]);
  return { url: (known ? local?.url : null) ?? remote.data ?? null, loading: !!path && (!known || remote.isLoading) };
}

// ---------------------------------------------------------------- budgets

export function useBudgets(tripId: string | undefined) {
  const demo = useIsDemo();
  const changes = useOutbox((s) => s.items);
  const select = useCallback((list: Budget[]) => applyBudgetChanges(list, changes, tripId ?? ''), [changes, tripId]);
  return useQuery({
    select,
    queryKey: keys.budgets(tripId ?? ''),
    enabled: !!tripId && !demo,
    queryFn: async () => unwrap(await supabase.from('budgets').select('*').eq('trip_id', tripId!)) as Budget[],
  });
}

// ---------------------------------------------------------------- currencies & rates

export function useCurrencyList() {
  const demo = useIsDemo();
  return useQuery({
    queryKey: keys.currencies,
    enabled: !demo,
    staleTime: 24 * 3600_000,
    queryFn: async () => {
      const list = unwrap(await supabase.from('currencies').select('*').order('sort_order')) as Currency[];
      registerCurrencies(list.map((c) => ({ ...c, code: c.code.trim() })));
      return list;
    },
  });
}

/** The fx-rates Edge Function's rates for a date. */
export async function fetchRates(date: string) {
  const { data, error } = await supabase.functions.invoke('fx-rates', { body: { date } });
  if (error) throw error;
  return data as RatesSnapshot;
}

/**
 * ILS rates for a date. Network first (via the fx-rates Edge Function), falling
 * back to the device cache so the conversion preview also works offline.
 */
export function useRates(date: string) {
  const demo = useIsDemo();
  const cache = usePrefs((s) => s.cacheRates);
  const query = useQuery({
    queryKey: keys.rates(date),
    enabled: !demo,
    staleTime: 30 * 60_000,
    retry: 1,
    queryFn: () => fetchRates(date),
  });
  useEffect(() => {
    if (query.data) cache(query.data);
  }, [query.data, cache]);
  return query;
}

// ---------------------------------------------------------------- realtime

/** Live sync: any change by either partner refreshes the affected lists. */
export function useTripRealtime(tripId: string | undefined) {
  const qc = useQueryClient();
  const demo = useIsDemo();
  useEffect(() => {
    if (!tripId || demo) return;
    const filter = `trip_id=eq.${tripId}`;
    const channel = supabase
      .channel(`trip:${tripId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses', filter }, () =>
        qc.invalidateQueries({ queryKey: keys.expenses(tripId) }),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trip_members', filter }, () =>
        qc.invalidateQueries({ queryKey: keys.members(tripId) }),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'budgets', filter }, () =>
        qc.invalidateQueries({ queryKey: keys.budgets(tripId) }),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'expense_categories', filter }, () =>
        qc.invalidateQueries({ queryKey: keys.categories(tripId) }),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'category_overrides', filter }, () =>
        qc.invalidateQueries({ queryKey: keys.categories(tripId) }),
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trip_checklist_items', filter }, () =>
        qc.invalidateQueries({ queryKey: keys.checklist(tripId) }),
      )
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'trips', filter: `id=eq.${tripId}` }, () =>
        qc.invalidateQueries({ queryKey: keys.trips }),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [tripId, qc, demo]);
}

// ---------------------------------------------------------------- personal preferences

/**
 * Order of the Home cards. Kept on the device for instant display and, for a
 * signed-in user, also in user_preferences so it follows them to every device.
 */
export function useHomeLayout(signedIn: boolean) {
  const demo = useIsDemo();
  const local = usePrefs((s) => s.homeOrder);
  const setLocal = usePrefs((s) => s.setHomeOrder);
  const qc = useQueryClient();
  const syncing = signedIn && !demo;
  const remote = useQuery({
    queryKey: keys.userPrefs,
    enabled: syncing,
    // Tiny row: ask again whenever the app opens or comes back to the front, so a
    // change made on another device (including a reset) shows up right away
    staleTime: 0,
    queryFn: async () =>
      unwrap(await supabase.from('user_preferences').select('home_layout').maybeSingle()) as { home_layout: string[] | null } | null,
  });

  const save = useMutation({
    mutationKey: ['home_layout'],
    // One save at a time, in the order they were made
    scope: { id: 'home_layout' },
    mutationFn: async (layout: string[] | null) =>
      unwrap(
        await supabase
          .from('user_preferences')
          .upsert({ home_layout: layout, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
          .select('home_layout')
          .single(),
      ),
    onSuccess: (row, layout) => {
      qc.setQueryData(keys.userPrefs, row);
      // Only the save of the latest order clears the pending flag
      const now = usePrefs.getState().homeOrder;
      if (sameOrder(layout, now) && (layout === null) === (now === null)) usePrefs.setState({ homeOrderDirty: false });
    },
  });
  const saveRef = useRef(save.mutate);
  saveRef.current = save.mutate;

  // Each time the account's copy arrives (also from the cache at start-up):
  // re-send an unsent change, adopt the account's order, or upload the first one
  useEffect(() => {
    if (!syncing || !remote.isSuccess) return;
    const st = usePrefs.getState();
    const next = layoutSyncAction(st.homeOrder, st.homeOrderDirty, remote.data);
    if (next.action === 'upload') saveRef.current(next.layout ?? null);
    else if (next.action === 'apply') setLocal(next.layout ?? null, false);
  }, [syncing, remote.isSuccess, remote.dataUpdatedAt]);

  // Arrows and drags can come in quick succession: save the final order once
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const setOrder = useCallback(
    (layout: string[] | null) => {
      setLocal(layout, syncing);
      if (!syncing) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => saveRef.current(usePrefs.getState().homeOrder), 700);
    },
    [syncing, setLocal],
  );

  return { order: local, setOrder };
}
