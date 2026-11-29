import { describe, expect, it } from 'vitest';
import { rememberSplit, resolveLastUsed } from '../lastSplit';

const ids = ['a', 'b', 'c'];
const run = (p: Partial<Parameters<typeof resolveLastUsed>[0]>, members = ids, me: string | null = 'a') =>
  resolveLastUsed({ paidBy: 'a', lastPayer: undefined, last: undefined, ...p }, members, me);

describe('resolveLastUsed (Apple Pay Approve / Edit)', () => {
  it('no memory: personal to the payer, never 50/50', () => {
    expect(run({})).toEqual({ payerId: 'a', splitType: 'personal', split: { type: 'personal', memberId: 'a' } });
  });
  it('alone in the trip: personal', () => {
    expect(run({ lastPayer: 'joint', last: { type: 'equal', scope: 'all' } }, ['a'])).toMatchObject({ payerId: 'a', splitType: 'personal' });
  });
  it('equal with everyone only when that was the last one', () => {
    expect(run({ lastPayer: 'a', last: { type: 'equal', scope: 'all' } })).toEqual({ payerId: 'a', splitType: 'equal', split: { type: 'equal', memberIds: ids } });
  });
  it('a subset, a percentage and a treat carry over exactly', () => {
    expect(run({ lastPayer: 'b', last: { type: 'equal', scope: 'subset', memberIds: ['a', 'b'] } })).toEqual({
      payerId: 'b',
      splitType: 'equal',
      split: { type: 'equal', memberIds: ['a', 'b'] },
    });
    expect(run({ lastPayer: 'a', last: { type: 'percent', percents: { a: 70, b: 30 } } }).split).toEqual({ type: 'percent', percents: { a: 70, b: 30 } });
    expect(run({ lastPayer: 'a', last: { type: 'treat' } })).toMatchObject({ payerId: 'a', splitType: 'treat' });
  });
  it('the last payer is applied; joint money is shared by everyone', () => {
    expect(run({ lastPayer: 'c', last: { type: 'personal', memberId: 'c' } })).toMatchObject({ payerId: 'c', split: { type: 'personal', memberId: 'c' } });
    expect(run({ lastPayer: 'joint', last: { type: 'personal', memberId: 'a' } })).toEqual({ payerId: null, splitType: 'equal', split: { type: 'equal', memberIds: ids } });
  });
  it('someone left the trip: the card owner, personal', () => {
    expect(run({ lastPayer: 'x', last: { type: 'equal', scope: 'subset', memberIds: ['a', 'x'] } })).toMatchObject({ payerId: 'a', splitType: 'personal' });
  });
  it('older saved preference: equal means everyone, personal stays personal', () => {
    expect(run({ lastPayer: 'a', legacy: 'equal' })).toMatchObject({ splitType: 'equal', split: { type: 'equal', memberIds: ids } });
    expect(run({ lastPayer: 'a', legacy: 'personal' })).toMatchObject({ splitType: 'personal' });
  });
});

describe('rememberSplit', () => {
  it('keeps who shares it and how', () => {
    expect(rememberSplit({ type: 'equal', memberIds: ['c', 'b', 'a'] }, ids)).toEqual({ type: 'equal', scope: 'all' });
    expect(rememberSplit({ type: 'equal', memberIds: ['a', 'b'] }, ids)).toEqual({ type: 'equal', scope: 'subset', memberIds: ['a', 'b'] });
    expect(rememberSplit({ type: 'personal', memberId: 'b' }, ids)).toEqual({ type: 'personal', memberId: 'b' });
    expect(rememberSplit({ type: 'treat' }, ids)).toEqual({ type: 'treat' });
    expect(rememberSplit({ type: 'amount', amounts: { a: 500, b: 300, c: 0 } }, ids)).toEqual({ type: 'equal', scope: 'subset', memberIds: ['a', 'b'] });
  });
});
