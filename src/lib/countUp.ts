// The numbers behind a total that counts up to its new value (Home total).
export const COUNT_UP_MS = 1000;

/** Cubic ease-out: fast at the start, settling into the exact end value. */
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/** The value shown `elapsed` ms into a count from `from` to `to` (whole minor units, exact at the end). */
export function countUpAt(from: number, to: number, elapsed: number, duration = COUNT_UP_MS): number {
  if (elapsed >= duration) return to;
  return Math.round(from + (to - from) * easeOutCubic(Math.max(0, elapsed) / duration));
}
