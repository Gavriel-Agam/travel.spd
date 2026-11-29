import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  activePayments,
  addPaymentEntry,
  BUILTIN_PAYMENTS,
  cleanPaymentName,
  deletePaymentEntry,
  editPaymentEntry,
  isBuiltinPayment,
  lastPaymentFor,
  legacyPaymentMethods,
  paymentColor,
  paymentEntries,
  paymentIcon,
  paymentLabel,
  renamePayment,
  reorderPayments,
} from '../payments';

const names: Record<string, string> = { 'payment.card': 'כרטיס', 'payment.cash': 'מזומן', 'payment.bit': 'ביט', 'payment.transfer': 'העברה' };
const t = ((k: string) => names[k] ?? k) as unknown as TFunction;

describe('payment methods', () => {
  it('translates built-ins (Bit included) and shows custom names as typed', () => {
    expect(paymentLabel('bit', t)).toBe('ביט');
    expect(paymentLabel('PayPal', t)).toBe('PayPal');
    expect(isBuiltinPayment('other')).toBe(true);
    expect(isBuiltinPayment('Revolut')).toBe(false);
  });

  it('cleans a new name and refuses empty, too long, built-in or duplicate names', () => {
    expect(cleanPaymentName('  Pay   Pal ', [], t)).toBe('Pay Pal');
    expect(cleanPaymentName('', [], t)).toBeNull();
    expect(cleanPaymentName('x'.repeat(31), [], t)).toBeNull();
    expect(cleanPaymentName('ביט', [], t)).toBeNull();
    expect(cleanPaymentName('BIT', [], t)).toBeNull();
    expect(cleanPaymentName('paypal', ['PayPal'], t)).toBeNull();
  });

  it('no longer offers bank transfer, but older expenses still show it', () => {
    expect(BUILTIN_PAYMENTS.map((p) => p.key)).toEqual(['card', 'cash', 'bit']);
    expect(paymentLabel('transfer', t)).toBe('העברה');
    expect(paymentIcon('transfer')).toBe('🏦');
    expect(cleanPaymentName('העברה', [], t)).toBeNull();
  });

  it('gives every method a steady chart colour', () => {
    expect(paymentColor('PayPal', '#000')).toBe(paymentColor('PayPal', '#000'));
    expect(paymentColor('unknown', '#123456')).toBe('#123456');
    expect(paymentColor('bit', '#000')).toMatch(/^#/);
  });
});

describe("the trip's payment list", () => {
  const legacy = { payment_methods: ['PayPal'], payment_config: null };
  const keys = (list: ReturnType<typeof paymentEntries>) => activePayments(list).map((e) => e.key);

  it('before any edit: the built-ins, then the trip\'s own', () => {
    expect(keys(paymentEntries(legacy))).toEqual(['card', 'cash', 'bit', 'PayPal']);
    expect(keys(paymentEntries({ payment_config: [{ key: 'bit' }, { key: 'card' }, { bad: 1 }] }))).toEqual(['bit', 'card']);
  });

  it('renames a built-in: shown with its new name, expenses keep the key', () => {
    const list = editPaymentEntry(paymentEntries(legacy), 'card', { name: 'Visa', icon: '💶', currency: 'EUR' }, t);
    expect(paymentLabel('card', t, list)).toBe('Visa');
    expect(paymentIcon('card', list)).toBe('💶');
    expect(list.find((e) => e.key === 'card')).toEqual({ key: 'card', name: 'Visa', icon: '💶', currency: 'EUR' });
    // Back to its default name: nothing stored
    expect(editPaymentEntry(list, 'card', { name: 'כרטיס', icon: '💳', currency: null }, t).find((e) => e.key === 'card')).toEqual({ key: 'card' });
  });

  it('refuses a name another method already has', () => {
    const list = paymentEntries(legacy);
    expect(renamePayment(list, 'PayPal', 'מזומן', t)).toBeNull();
    expect(renamePayment(list, 'card', 'paypal', t)).toBeNull();
    expect(renamePayment(list, 'card', '  Visa  Gold ', t)).toBe('Visa Gold');
    expect(renamePayment(list, 'card', 'כרטיס', t)).toBe('כרטיס');
  });

  it('deletes any method; a renamed one stays hidden so past expenses keep its name', () => {
    let list = editPaymentEntry(paymentEntries(legacy), 'PayPal', { name: 'PayPal EUR', icon: null, currency: null }, t);
    list = deletePaymentEntry(deletePaymentEntry(list, 'cash'), 'PayPal');
    expect(keys(list)).toEqual(['card', 'bit']);
    expect(paymentLabel('PayPal', t, list)).toBe('PayPal EUR');
    expect(list.some((e) => e.key === 'cash')).toBe(false);
    expect(legacyPaymentMethods(list)).toEqual([]);
  });

  it('adding a deleted one brings it back instead of a second copy', () => {
    const list = deletePaymentEntry(paymentEntries(legacy), 'cash');
    const back = addPaymentEntry(list, 'מזומן', t);
    expect(back?.key).toBe('cash');
    expect(keys(back!.entries)).toEqual(['card', 'bit', 'PayPal', 'cash']);
    expect(addPaymentEntry(list, 'paypal', t)).toBeNull();
    const added = addPaymentEntry(list, ' Revolut ', t);
    expect(added?.key).toBe('Revolut');
    expect(legacyPaymentMethods(added!.entries)).toEqual(['PayPal', 'Revolut']);
  });

  it('reorders the offered ones; deleted ones stay after them', () => {
    let list = editPaymentEntry(paymentEntries(legacy), 'bit', { name: 'Bit Pay', icon: null, currency: null }, t);
    list = deletePaymentEntry(list, 'bit');
    const moved = reorderPayments(list, ['PayPal', 'card']);
    expect(moved.map((e) => e.key)).toEqual(['PayPal', 'card', 'cash', 'bit']);
    expect(keys(moved)).toEqual(['PayPal', 'card', 'cash']);
  });

  it('a new expense starts only with a method the trip still offers', () => {
    expect(lastPaymentFor({ t1: 'cash' }, null, 't1', [], ['card', 'bit'])).toBeNull();
    expect(lastPaymentFor({ t1: 'cash' }, 'bit', 't1', [], ['card', 'bit'])).toBe('bit');
  });
});
