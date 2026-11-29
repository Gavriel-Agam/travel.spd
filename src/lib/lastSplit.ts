// The split and payer last saved in a trip, kept on this device. Every save
// (the form, voice, Smart import, Apple Pay Approve / Edit) writes it; one-tap
// Approve on a pending Apple Pay payment and its Edit form start from it.
import type { SplitConfig, SplitType } from './split';
import { splitFromStored, storedFromSplit, type StoredSplit } from './voice';

/** How the last expense was split (an amounts split is kept as an equal split over the same people: amounts don't carry to another total). */
export type LastUsedSplit = StoredSplit | { type: 'treat' };

/** What to remember for a split that was just saved. */
export function rememberSplit(split: SplitConfig, memberIds: readonly string[]): LastUsedSplit | null {
  const ids = [...memberIds];
  switch (split.type) {
    case 'treat':
      return { type: 'treat' };
    case 'amount': {
      const who = Object.entries(split.amounts)
        .filter(([, v]) => v > 0)
        .map(([id]) => id);
      return who.length ? storedFromSplit({ type: 'equal', memberIds: who }, ids) : null;
    }
    default:
      return storedFromSplit(split, ids);
  }
}

/**
 * The payer and split a pending payment is approved (or its Edit form opens)
 * with: the ones last saved in this trip when they still fit today's members;
 * no memory, a member who left, or alone in the trip: personal to the payer.
 * Joint money (no payer) is always shared equally by everyone.
 */
export function resolveLastUsed(
  p: {
    paidBy: string | null;
    lastPayer: string | undefined;
    last: LastUsedSplit | undefined;
    /** What older versions kept (equal = everyone, personal = the payer's), used until a save writes `last`. */
    legacy?: 'equal' | 'personal';
  },
  memberIds: readonly string[],
  me: string | null,
): { payerId: string | null; splitType: SplitType; split: SplitConfig } {
  const ids = [...memberIds];
  const has = (id: string | null | undefined): id is string => !!id && ids.includes(id);
  const fallbackPayer = has(p.paidBy) ? p.paidBy : has(me) ? me : ids[0] ?? null;
  const personalTo = (id: string) => ({ payerId: id, splitType: 'personal' as const, split: { type: 'personal' as const, memberId: id } });
  const everyone = (payerId: string | null) => ({ payerId, splitType: 'equal' as const, split: { type: 'equal' as const, memberIds: ids } });

  if (ids.length < 2) return fallbackPayer ? personalTo(fallbackPayer) : everyone(null);
  // The payer: as last saved (joint money included) while still on the trip, else who the card belongs to
  const payerId = p.lastPayer === 'joint' ? null : has(p.lastPayer) ? p.lastPayer : fallbackPayer;
  if (payerId === null) return everyone(null);
  const solo = personalTo(payerId);
  if (!p.last) return p.legacy === 'equal' ? everyone(payerId) : solo;
  if (p.last.type === 'treat') return { payerId, splitType: 'treat', split: { type: 'treat' } };
  const split = splitFromStored(p.last, ids);
  return split ? { payerId, splitType: split.type, split } : solo;
}
