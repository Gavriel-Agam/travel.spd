import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTripChanges } from '@/api/queries';
import { useT } from '@/i18n';
import { HOME_CURRENCY } from '@/lib/currencies';
import { blockedInDemo } from '@/lib/demoPrompt';
import {
  activePayments,
  addPaymentEntry,
  deletePaymentEntry,
  editPaymentEntry,
  isBuiltinPayment,
  MAX_CUSTOM_PAYMENTS,
  PAYMENT_ICONS,
  PAYMENT_NAME_MAX,
  paymentEntries,
  paymentIcon,
  paymentLabel,
  renamePayment,
  reorderPayments,
  type PaymentEntry,
} from '@/lib/payments';
import { dissolveThen } from '@/store/dissolve';
import { space, useColors } from '@/theme';
import type { Trip } from '@/types/db';
import { SortableList } from './SortableList';
import { Button, Chip, Field, IconButton, Text, tap } from './primitives';

const dustId = (key: string) => `payment:${key}`;

/**
 * The trip's payment methods: drag ⋮⋮ to reorder, tap one to rename it or
 * change its icon or currency, 🗑 to delete it (it turns to dust, no
 * question: past expenses keep it), and add a new one. Built-ins too. Every
 * change shows at once and syncs through the offline queue. Used in Settings
 * and in the expense form's "+" sheet.
 */
export function PaymentMethodsEditor({ trip, onAdded, addTitle }: {
  trip: Trip;
  /** A method was added (the form picks it). */
  onAdded?: (key: string) => void;
  /** The add button's text (the form: "add and pick"). */
  addTitle?: string;
}) {
  const { t } = useT();
  const c = useColors();
  const qc = useQueryClient();
  const changes = useTripChanges(trip.id);
  const entries = paymentEntries(trip);
  // The newest list for changes made after an animation (a delete)
  const live = useRef(entries);
  live.current = entries;
  const active = activePayments(entries);

  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('');
  const [currency, setCurrency] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const commit = (next: PaymentEntry[]) => {
    if (blockedInDemo(qc)) return false;
    changes.setPaymentConfig(next);
    return true;
  };

  function open(key: string) {
    setEditing(key);
    setName(paymentLabel(key, t, entries));
    setIcon(paymentIcon(key, entries));
    setCurrency(entries.find((e) => e.key === key)?.currency ?? null);
    setNameError(null);
  }

  function saveEdit() {
    if (!editing) return;
    const clean = renamePayment(entries, editing, name, t);
    if (!clean) return setNameError(name.trim() ? t('payment.addInvalid') : t('payment.nameRequired'));
    if (commit(editPaymentEntry(entries, editing, { name: clean, icon, currency }, t))) setEditing(null);
  }

  function remove(key: string) {
    if (blockedInDemo(qc)) return;
    if (editing === key) setEditing(null);
    dissolveThen(dustId(key), () => changes.setPaymentConfig(deletePaymentEntry(live.current, key)));
  }

  function add() {
    const res = addPaymentEntry(entries, newName, t);
    if (!res) {
      const own = active.filter((e) => !isBuiltinPayment(e.key)).length;
      return setAddError(own >= MAX_CUSTOM_PAYMENTS ? t('payment.addLimit', { count: MAX_CUSTOM_PAYMENTS }) : newName.trim() ? t('payment.addInvalid') : null);
    }
    if (!commit(res.entries)) return;
    setNewName('');
    setAddError(null);
    onAdded?.(res.key);
  }

  // Currencies offered for a method: none, the trip's, shekel, dollar, euro (and the one it has)
  const current = editing ? entries.find((e) => e.key === editing)?.currency : null;
  const currencies = [...new Set([trip.default_currency, HOME_CURRENCY, 'USD', 'EUR', ...(current ? [current] : [])])];

  return (
    <View style={{ gap: space.md }}>
      {editing ? null : active.length ? (
        <View style={{ gap: space.sm }}>
          <SortableList
            arrows={false}
            items={active.map((e) => ({
              key: e.key,
              label: paymentLabel(e.key, t, entries),
              icon: paymentIcon(e.key, entries),
              sub: e.currency ?? undefined,
              onPress: () => open(e.key),
              dissolveId: dustId(e.key),
              end: <IconButton name="trash-outline" color={c.danger} onPress={() => remove(e.key)} label={t('payment.deleteA11y', { name: paymentLabel(e.key, t, entries) })} />,
            }))}
            onChange={(keys) => commit(reorderPayments(live.current, keys))}
          />
          <Text variant="caption" muted>
            {t('payment.manageHint')}
          </Text>
        </View>
      ) : (
        <Text muted>{t('payment.empty')}</Text>
      )}

      {editing ? (
        <View style={{ gap: space.md }}>
          <Text variant="label">{t('payment.editTitle')}</Text>
          <Field
            label={t('payment.addLabel')}
            value={name}
            onChangeText={(v) => {
              setName(v);
              setNameError(null);
            }}
            maxLength={PAYMENT_NAME_MAX}
            returnKeyType="done"
            onSubmitEditing={saveEdit}
            error={nameError}
          />
          <View style={{ gap: space.sm }}>
            <Text variant="label" muted>
              {t('payment.icon')}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              {[...new Set([paymentIcon(editing), ...PAYMENT_ICONS])].map((em) => (
                <Pressable
                  key={em}
                  accessibilityRole="button"
                  accessibilityLabel={em}
                  accessibilityState={{ selected: icon === em }}
                  onPress={() => {
                    tap();
                    setIcon(em);
                  }}
                  style={({ pressed }) => ({
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: icon === em ? c.primarySoft : c.cardAlt,
                    borderWidth: 1.5,
                    borderColor: icon === em ? c.primary : 'transparent',
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text style={{ fontSize: 22 }}>{em}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={{ gap: space.sm }}>
            <Text variant="label" muted>
              {t('payment.currency')}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              <Chip label={t('payment.currencyNone')} selected={!currency} onPress={() => setCurrency(null)} />
              {currencies.map((code) => (
                <Chip key={code} label={code} selected={currency === code} onPress={() => setCurrency(code)} />
              ))}
            </View>
            <Text variant="caption" muted>
              {t('payment.currencyHint')}
            </Text>
          </View>
          <Button title={t('common.save')} onPress={saveEdit} />
          <Button title={t('common.cancel')} variant="secondary" onPress={() => setEditing(null)} />
          <Button title={t('common.delete')} variant="danger" icon="trash-outline" onPress={() => remove(editing)} />
        </View>
      ) : null}

      {editing ? null : (
      <View style={{ gap: space.sm }}>
        <Field
          label={t('payment.addNew')}
          value={newName}
          onChangeText={(v) => {
            setNewName(v);
            setAddError(null);
          }}
          placeholder={t('payment.addPlaceholder')}
          maxLength={PAYMENT_NAME_MAX}
          returnKeyType="done"
          onSubmitEditing={add}
          error={addError}
        />
        <Button title={addTitle ?? t('payment.add')} icon="add" variant="secondary" onPress={add} disabled={!newName.trim()} />
        <Text variant="caption" muted>
          {t('payment.removeHint')}
        </Text>
      </View>
      )}
    </View>
  );
}
