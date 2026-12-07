import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/deviceStorage', () => {
  const mem = new Map<string, string>();
  return {
    persistStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    },
  };
});
vi.mock('@/lib/supabase', () => ({ supabase: {}, errorCode: () => 'unknown' }));

const { useOutbox, editKey, deleteKey, restoreKey, expenseIdOf, setInFlight } = await import('@/store/outbox');
const { isOwnChange } = await import('../expenseVersion');
const { mergePending } = await import('../pending');

const base = { tripId: 't1', createdBy: 'me', queuedAt: '2026-12-06T10:00:00Z' };
const payload = { amount_minor: 100 } as never;

describe('deleting an expense with changes still queued', () => {
  beforeEach(() => useOutbox.setState({ items: [] }));

  it('drops a queued Approve or edit, even a refused one, and keeps its starting version', () => {
    const s = useOutbox.getState();
    s.queueUpdate({ ...base, expenseId: 'e1', expectedVersion: 3, payload });
    s.fail(editKey('e1'), 'conflict');
    s.queueDelete({ ...base, expenseId: 'e1', expectedVersion: 4 });
    const items = useOutbox.getState().items;
    expect(items.map((i) => i.clientId)).toEqual([deleteKey('e1')]);
    expect(items[0]).toMatchObject({ kind: 'delete', expectedVersion: 3 });
    expect(items[0].error).toBeUndefined();
  });

  it('a new expense never sent is just dropped: nothing is sent', () => {
    const s = useOutbox.getState();
    s.add({ ...base, clientId: 'c1', payload: { amount_minor: 100, client_id: 'c1' } } as never);
    s.queueDelete({ ...base, expenseId: 'c1', expectedVersion: 0 });
    expect(useOutbox.getState().items).toEqual([]);
  });

  it('replaces an earlier refused delete and drops a restore; other expenses untouched', () => {
    const s = useOutbox.getState();
    s.queueDelete({ ...base, expenseId: 'e1', expectedVersion: 2 });
    s.fail(deleteKey('e1'), 'conflict');
    s.add({ ...base, kind: 'restore', clientId: restoreKey('e1'), expenseId: 'e1', snapshot: {} as never });
    s.queueUpdate({ ...base, expenseId: 'e2', expectedVersion: 1, payload });
    s.queueDelete({ ...base, expenseId: 'e1', expectedVersion: 5 });
    const items = useOutbox.getState().items;
    expect(items.map((i) => i.clientId).sort()).toEqual([deleteKey('e1'), editKey('e2')].sort());
    expect(items.find((i) => i.clientId === deleteKey('e1'))?.error).toBeUndefined();
  });

  it('retries refused edits and deletes, not other refused changes', () => {
    const s = useOutbox.getState();
    s.queueUpdate({ ...base, expenseId: 'e1', expectedVersion: 1, payload });
    s.fail(editKey('e1'), 'conflict');
    s.add({ ...base, clientId: 'c9', payload: { amount_minor: 100, client_id: 'c9' } } as never);
    s.fail('c9', 'forbidden');
    s.retryRefused();
    const items = useOutbox.getState().items;
    expect(items.find((i) => i.clientId === editKey('e1'))?.error).toBeUndefined();
    expect(items.find((i) => i.clientId === 'c9')?.error).toBe('forbidden');
  });

  it('knows which expense a queued change is about', () => {
    expect(expenseIdOf({ ...base, clientId: 'c1', payload } as never)).toBe('c1');
    expect(expenseIdOf({ ...base, kind: 'update', clientId: editKey('e1'), expenseId: 'e1', expectedVersion: 1, payload })).toBe('e1');
    expect(expenseIdOf({ ...base, kind: 'trip', clientId: 'trip:t1', patch: {} })).toBeNull();
  });
});

describe('a new expense changed or deleted while it is being sent', () => {
  const create = { ...base, clientId: 'c1', payload: { trip_id: 't1', amount_minor: 100, client_id: 'c1' } } as never;
  const row = { id: 'srv1', version: 1 };
  beforeEach(() => {
    useOutbox.setState({ items: [] });
    setInFlight('c1', false);
  });

  it('deleted in flight: kept hidden, then its server copy is deleted', () => {
    const s = useOutbox.getState();
    s.add(create);
    setInFlight('c1', true);
    s.queueDelete({ ...base, expenseId: 'c1', expectedVersion: 0 });
    expect(useOutbox.getState().items).toMatchObject([{ clientId: 'c1', cancelled: true }]);
    // Neither the queued copy nor the server's (once it arrives) is shown
    const saved = [{ id: 'srv1', client_id: 'c1', occurred_at: '2026-12-06' }] as never;
    expect(mergePending(saved, useOutbox.getState().items, 't1')).toEqual([]);
    setInFlight('c1', false);
    s.settleCreate('c1', base.queuedAt, row);
    expect(useOutbox.getState().items).toMatchObject([{ kind: 'delete', clientId: deleteKey('srv1'), expenseId: 'srv1', expectedVersion: 1 }]);
  });

  it('changed in flight: the change is queued as an edit of the saved expense', () => {
    const s = useOutbox.getState();
    s.add(create);
    setInFlight('c1', true);
    s.patchCreate('c1', { amount_minor: 250 } as never);
    s.settleCreate('c1', base.queuedAt, row);
    const items = useOutbox.getState().items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'update', clientId: editKey('srv1'), expenseId: 'srv1', expectedVersion: 1, payload: { amount_minor: 250 } });
    expect((items[0] as { payload: object }).payload).not.toHaveProperty('client_id');
  });

  it('unchanged: done', () => {
    useOutbox.getState().add(create);
    useOutbox.getState().settleCreate('c1', base.queuedAt, row);
    expect(useOutbox.getState().items).toEqual([]);
  });
});

describe('own change or a partner’s', () => {
  it('the last change was mine: not a real conflict', () => {
    expect(isOwnChange({ updated_by: 'me', created_by: 'other' }, 'me')).toBe(true);
    expect(isOwnChange({ updated_by: null, created_by: 'me' }, 'me')).toBe(true);
  });
  it('a partner changed it, or no user: a real conflict', () => {
    expect(isOwnChange({ updated_by: 'other', created_by: 'me' }, 'me')).toBe(false);
    expect(isOwnChange({ updated_by: 'me', created_by: 'me' }, null)).toBe(false);
  });
});
