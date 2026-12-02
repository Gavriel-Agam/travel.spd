import { describe, expect, it } from 'vitest';
import { activeCount } from '@/lib/ledger';

describe('activeCount', () => {
  it('skips people removed from the trip', () => {
    const m = new Map([
      ['a', { removed_at: null }],
      ['b', { removed_at: '2026-12-01T10:00:00Z' }],
    ]);
    expect(activeCount(m)).toBe(1);
  });
  it('counts everyone still on the trip', () => {
    expect(activeCount(new Map([['a', {}], ['b', { removed_at: null }]]))).toBe(2);
  });
});
