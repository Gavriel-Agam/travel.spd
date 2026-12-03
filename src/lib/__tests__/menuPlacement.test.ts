import { describe, expect, it } from 'vitest';
import { menuPlacement } from '../menuPlacement';

describe('menuPlacement', () => {
  it('opens below when there is room', () => {
    const p = menuPlacement({ anchorY: 100, anchorH: 40, menuH: 200, winH: 812 });
    expect(p.up).toBe(false);
    expect(p).toMatchObject({ top: 146 });
  });
  it('flips up near the bottom edge', () => {
    const p = menuPlacement({ anchorY: 700, anchorH: 40, menuH: 160, winH: 812, insetBottom: 34 });
    expect(p.up).toBe(true);
    expect(p).toMatchObject({ bottom: 812 - 700 + 6 });
    expect(p.maxHeight).toBeGreaterThanOrEqual(160);
  });
  it('stays below when above has even less room', () => {
    const p = menuPlacement({ anchorY: 60, anchorH: 40, menuH: 900, winH: 812 });
    expect(p.up).toBe(false);
  });
});
