// Changes made while offline (or when a save failed for lack of signal). Kept
// on the device until the server has confirmed them, sent oldest first.
// - create: a new expense; its client_id makes a retry return the saved row
//   instead of adding it twice.
// - update / delete: an existing expense, with the version it was changed
//   from, so a partner's edit made in the meantime is detected, not overwritten.
// - trip / category / override / budget / member: a change to the trip's
//   settings (details, colour, category order, own payment methods, categories,
//   budget, your own name). A second change to the same thing is merged into
//   the first, in its place in the queue (so a category added offline is still
//   created before an expense that uses it). See lib/pendingChanges.
import { persistStorage } from '@/lib/deviceStorage';
import { isExpenseItem, mergeChange } from '@/lib/pendingChanges';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SaveExpenseInput } from '@/api/queries';
import type { Budget, Category, CategoryOverride, ChecklistItem, ChecklistList, Expense, Member, Trip } from '@/types/db';

type Base = {
  /** create: the new expense's client id. update: `edit:<expense id>`. delete: `del:<expense id>`. Settings: see lib/pendingChanges. */
  clientId: string;
  tripId: string;
  createdBy: string;
  /** When it was queued, or last changed (a merged change gets a new time). */
  queuedAt: string;
  /** Set when the server rejected it for a reason other than connectivity. */
  error?: string;
};

/**
 * `cancelled`: deleted on this phone while it was being sent, so the server may
 * already have it. It is never shown; once the server's copy is known it is
 * deleted there too (see settleCreate).
 */
export type CreateItem = Base & { kind?: 'create'; payload: SaveExpenseInput & { client_id: string }; cancelled?: boolean };
/** `auto`: an automatic fix (the country pass), dropped quietly if the server refuses it; a later edit by hand replaces the flag. */
export type UpdateItem = Base & { kind: 'update'; expenseId: string; expectedVersion: number; payload: SaveExpenseInput; auto?: boolean };
/** `snapshot`: the expense as it was, so Recently deleted can list it before the server has the delete. */
export type DeleteItem = Base & { kind: 'delete'; expenseId: string; expectedVersion: number; snapshot?: Expense };
/** Restore a deleted expense (Recently deleted); `snapshot` shows it in the lists until the server confirms. */
export type RestoreItem = Base & { kind: 'restore'; expenseId: string; snapshot: Expense };

export type TripPatch = Partial<Pick<Trip, 'name' | 'start_date' | 'end_date' | 'default_currency' | 'theme_color' | 'category_order' | 'payment_methods' | 'payment_config' | 'card_fx_fee_pct' | 'countries'>>;
/** The trip's details, colour, category order or own payment methods. */
export type TripItem = Base & { kind: 'trip'; patch: TripPatch };
/** One of the trip's own categories, added (`create`) or changed (archived = deleted from the list). */
export type CategoryItem = Base & { kind: 'category'; categoryId: string; create: boolean; fields: Partial<Pick<Category, 'name' | 'icon' | 'color' | 'image' | 'archived'>> };
/** The trip's edit of a built-in category: back to the default first when `reset`, then these fields. */
export type OverrideItem = Base & { kind: 'override'; categoryId: string; reset: boolean; fields: Partial<Pick<CategoryOverride, 'name' | 'icon' | 'color' | 'image' | 'hidden'>> };
/** A budget amount; null removes it. */
export type BudgetItem = Base & { kind: 'budget'; scope: Budget['scope']; categoryId: string | null; memberId: string | null; amount: number | null };
/** Your own name or colour in the trip. */
export type MemberItem = Base & { kind: 'member'; memberId: string; patch: Partial<Pick<Member, 'display_name' | 'color' | 'card_fx_fee_pct'>> };

/**
 * A trip checklist item added (`create`), changed or removed (`remove`). Added
 * and removed before it was sent: nothing is sent at all.
 */
export type ChecklistChange = Base & {
  kind: 'checklist';
  itemId: string;
  listType: ChecklistList;
  /** Who added it (the "brought" list is theirs only); shown at once before the server has it. */
  userId: string;
  create: boolean;
  remove: boolean;
  fields: Partial<Pick<ChecklistItem, 'title' | 'is_checked' | 'sort_order'>>;
};

/**
 * A trip created on this device (offline or not yet confirmed). The ids are made
 * here, so the trip, its owner and anything added to it meanwhile show at once;
 * sent first (it is queued before anything that belongs to it).
 */
export type NewTripItem = Base & {
  kind: 'newTrip';
  trip: Trip;
  member: Member;
};

export type ChangeItem = TripItem | CategoryItem | OverrideItem | BudgetItem | MemberItem | ChecklistChange;
export type OutboxItem = CreateItem | UpdateItem | DeleteItem | RestoreItem | ChangeItem | NewTripItem;

export const editKey = (expenseId: string) => `edit:${expenseId}`;
export const deleteKey = (expenseId: string) => `del:${expenseId}`;
export const restoreKey = (expenseId: string) => `restore:${expenseId}`;
/** The expense a queued expense change is about (a new one: its client id, which is also its id). */
export function expenseIdOf(item: OutboxItem): string | null {
  if (item.kind === 'update' || item.kind === 'delete' || item.kind === 'restore') return item.expenseId;
  if (!item.kind || item.kind === 'create') return item.clientId;
  return null;
}
export const newTripKey = (tripId: string) => `newtrip:${tripId}`;

/** Queued changes being sent right now (by client id). Not saved: after a restart nothing is in flight. */
const inFlight = new Set<string>();
export function setInFlight(clientId: string, on: boolean) {
  if (on) inFlight.add(clientId);
  else inFlight.delete(clientId);
}
export const isInFlight = (clientId: string) => inFlight.has(clientId);

type OutboxState = {
  items: OutboxItem[];
  add: (item: OutboxItem) => void;
  /** Queue an edit of a saved expense (a second edit replaces the first). */
  queueUpdate: (item: Omit<UpdateItem, 'kind' | 'clientId'>) => void;
  /** Queue a delete of an expense: drops everything else queued for it; one never sent is just dropped. */
  queueDelete: (item: Omit<DeleteItem, 'kind' | 'clientId'>) => void;
  /** Restore a deleted expense: a delete not sent yet is just dropped; otherwise the restore is queued. */
  queueRestore: (item: Omit<RestoreItem, 'kind' | 'clientId'>) => void;
  /** Queue a settings change, merged into an earlier one to the same thing (kept in its place). */
  queueChange: (item: ChangeItem) => void;
  /** Change a queued new expense in place (e.g. moved to another day before it was sent). */
  patchCreate: (clientId: string, patch: Partial<SaveExpenseInput>) => void;
  /** Done with it. With `queuedAt`, only if it wasn't changed again since (that newer change still has to be sent). */
  remove: (clientId: string, queuedAt?: string) => void;
  fail: (clientId: string, error: string) => void;
  /**
   * A new expense the server now has (as `row`). Whatever happened to it on the
   * phone while it was being sent follows it: deleted meanwhile, a delete is
   * queued; changed meanwhile, the change is queued as an edit; otherwise it is done.
   */
  settleCreate: (clientId: string, sentAt: string, row: { id: string; version: number }) => void;
  /** Drops everything queued for this expense (it was deleted). */
  purgeExpense: (expenseId: string) => void;
  /** Edits and deletes refused earlier: tried once more (a conflict with the user's own change is now resolved when sent). */
  retryRefused: () => void;
};

export const useOutbox = create<OutboxState>()(
  persist(
    (set) => ({
      items: [],
      add: (item) => set((s) => ({ items: [...s.items.filter((i) => i.clientId !== item.clientId), item] })),
      queueUpdate: (item) =>
        set((s) => {
          const clientId = editKey(item.expenseId);
          const prev = s.items.find((i) => i.clientId === clientId) as UpdateItem | undefined;
          // Keep the version the first offline edit started from
          const next: UpdateItem = { ...item, kind: 'update', clientId, expectedVersion: prev?.expectedVersion ?? item.expectedVersion, error: undefined };
          return { items: [...s.items.filter((i) => i.clientId !== clientId), next] };
        }),
      queueDelete: (item) =>
        set((s) => {
          const create = s.items.find((i) => (!i.kind || i.kind === 'create') && i.clientId === item.expenseId) as CreateItem | undefined;
          // Anything still queued for it (an edit, an Approve, a restore, an earlier delete, sent or refused) is superseded
          const rest = s.items.filter((i) => !(isExpenseItem(i) && expenseIdOf(i) === item.expenseId));
          // Being sent right now: the server may get it, so it stays (hidden) until its server copy can be deleted
          if (create && inFlight.has(create.clientId)) return { items: [...rest, { ...create, cancelled: true }] };
          // Never reached the server: dropping it from the phone is the whole delete
          if (create) return { items: rest };
          const edit = s.items.find((i) => i.clientId === editKey(item.expenseId)) as UpdateItem | undefined;
          const next: DeleteItem = { ...item, kind: 'delete', clientId: deleteKey(item.expenseId), expectedVersion: edit?.expectedVersion ?? item.expectedVersion };
          return { items: [...rest, next] };
        }),
      retryRefused: () =>
        set((s) =>
          s.items.some((i) => i.error && (i.kind === 'update' || i.kind === 'delete'))
            ? { items: s.items.map((i) => (i.error && (i.kind === 'update' || i.kind === 'delete') ? { ...i, error: undefined } : i)) }
            : s,
        ),
      purgeExpense: (expenseId) => set((s) => ({ items: s.items.filter((i) => !(isExpenseItem(i) && expenseIdOf(i) === expenseId)) })),
      queueRestore: (item) =>
        set((s) => {
          const del = s.items.find((i) => i.clientId === deleteKey(item.expenseId) && !i.error);
          if (del) return { items: s.items.filter((i) => i !== del) };
          const next: RestoreItem = { ...item, kind: 'restore', clientId: restoreKey(item.expenseId) };
          return { items: [...s.items.filter((i) => i.clientId !== next.clientId), next] };
        }),
      queueChange: (item) =>
        set((s) => {
          const at = s.items.findIndex((i) => i.clientId === item.clientId);
          if (at < 0) return { items: [...s.items, item] };
          const items = s.items.slice();
          items[at] = { ...mergeChange(items[at], item), error: undefined };
          return { items };
        }),
      patchCreate: (clientId, patch) =>
        set((s) => ({
          items: s.items.map((i) =>
            i.clientId === clientId && (!i.kind || i.kind === 'create') ? { ...i, queuedAt: new Date().toISOString(), payload: { ...(i as CreateItem).payload, ...patch } } : i,
          ),
        })),
      remove: (clientId, queuedAt) =>
        set((s) => ({ items: s.items.filter((i) => i.clientId !== clientId || (queuedAt !== undefined && i.queuedAt !== queuedAt)) })),
      fail: (clientId, error) => set((s) => ({ items: s.items.map((i) => (i.clientId === clientId ? { ...i, error } : i)) })),
      settleCreate: (clientId, sentAt, row) =>
        set((s) => {
          const cur = s.items.find((i) => i.clientId === clientId && (!i.kind || i.kind === 'create')) as CreateItem | undefined;
          if (!cur) return s;
          const others = s.items.filter((i) => i !== cur);
          const common = { tripId: cur.tripId, createdBy: cur.createdBy, queuedAt: new Date().toISOString() };
          if (cur.cancelled) {
            const del: DeleteItem = { ...common, kind: 'delete', clientId: deleteKey(row.id), expenseId: row.id, expectedVersion: row.version };
            return { items: [...others.filter((i) => i.clientId !== del.clientId), del] };
          }
          if (cur.queuedAt !== sentAt) {
            const { client_id: _c, ...payload } = cur.payload;
            const edit: UpdateItem = { ...common, kind: 'update', clientId: editKey(row.id), expenseId: row.id, expectedVersion: row.version, payload };
            return { items: [...others.filter((i) => i.clientId !== edit.clientId), edit] };
          }
          return { items: others };
        }),
    }),
    { name: 'travelspend-outbox', storage: createJSONStorage(persistStorage) },
  ),
);

/** When everything last finished syncing, so the banner can say "all synced" for a moment. */
export const useSyncFlash = create<{ at: number; flash: () => void }>((set) => ({
  at: 0,
  flash: () => set({ at: Date.now() }),
}));
