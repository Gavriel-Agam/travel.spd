import { describe, expect, it } from 'vitest';
import { countUpAt, easeOutCubic } from '../countUp';

describe('countUpAt', () => {
  it('starts at the old total and lands exactly on the new one at 1 s', () => {
    expect(countUpAt(100_000, 250_000, 0)).toBe(100_000);
    expect(countUpAt(100_000, 250_000, 1000)).toBe(250_000);
    expect(countUpAt(100_000, 250_000, 5000)).toBe(250_000);
  });
  it('eases out: most of the way there by the halfway point', () => {
    const mid = countUpAt(0, 150_000, 500);
    expect(mid).toBe(Math.round(150_000 * 0.875));
    expect(Number.isInteger(countUpAt(0, 999, 333))).toBe(true);
  });
  it('the curve is 0 at the start and 1 at the end', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
  });
});
