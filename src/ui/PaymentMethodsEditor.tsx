import Ionicons from '@expo/vector-icons/Ionicons';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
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
import { radius, space, useColors } from '@/theme';
import type { Trip } from '@/types/db';
import { Collapse } from './Collapse';
import { SortableList } from './SortableList';
import { Button, Chip, Field, IconButton, Text, tap } from './primitives';

const dustId = (key: string) => `payment:${key}`;
/** The add row's own key for the open panel. */
const NEW = '\u0000new';
// Same height as the method rows (SortableList)
const ROW = 56;

/**
 * The trip's payment methods: drag ⋮⋮ to reorder, tap a row to open its edit
 * panel right under it (name, icon, currency; tap again to close), 🗑 to
 * delete it (it turns to dust, no question: past expenses keep it), and the
 * dashed row at the bottom to add one in place. Built-ins too. Every change
 * shows at once and syncs through the offline queue. Used in Settings and in
 * the expense form's "+" sheet (the ⓘ next to their titles explains it).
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

  // The one open panel: a method's key, the add row, or none
  const [open, setOpen] = useState<string | null>(null);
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

  function toggle(key: string) {
    if (open === key) return setOpen(null);
    setOpen(key);
    setName(paymentLabel(key, t, entries));
    setIcon(paymentIcon(key, entries));
    setCurrency(entries.find((e) => e.key === key)?.currency ?? null);
    setNameError(null);
  }

  function saveEdit(key: string) {
    const clean = renamePayment(entries, key, name, t);
    if (!clean) return setNameError(name.trim() ? t('payment.addInvalid') : t('payment.nameRequired'));
    if (commit(editPaymentEntry(entries, key, { name: clean, icon, currency }, t))) setOpen(null);
  }

  function remove(key: string) {
    if (blockedInDemo(qc)) return;
    if (open === key) setOpen(null);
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
    setOpen(null);
    onAdded?.(res.key);
  }

  // Currencies offered for a method: none, the trip's, shekel, dollar, euro (and the one it has)
  const currencyChoices = (key: string) => {
    const has = entries.find((e) => e.key === key)?.currency;
    return [...new Set([trip.default_currency, HOME_CURRENCY, 'USD', 'EUR', ...(has ? [has] : [])])];
  };

  // The edit panel under a method's row
  const panel = (key: string) => (
    <View style={{ gap: space.md, paddingTop: space.md, paddingBottom: space.sm, paddingHorizontal: space.xs }}>
      <Field
        label={t('payment.addLabel')}
        value={name}
        onChangeText={(v) => {
          setName(v);
          setNameError(null);
        }}
        maxLength={PAYMENT_NAME_MAX}
        returnKeyType="done"
        onSubmitEditing={() => saveEdit(key)}
        error={nameError}
      />
      <View style={{ gap: space.sm }}>
        <Text variant="label" muted>
          {t('payment.icon')}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {[...new Set([paymentIcon(key), ...PAYMENT_ICONS])].map((em) => (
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
          {currencyChoices(key).map((code) => (
            <Chip key={code} label={code} selected={currency === code} onPress={() => setCurrency(code)} />
          ))}
        </View>
      </View>
      <Button title={t('common.save')} onPress={() => saveEdit(key)} />
    </View>
  );

  const adding = open === NEW;

  return (
    <View style={{ gap: 8 }}>
      {active.length ? (
        <SortableList
          arrows={false}
          items={active.map((e) => ({
            key: e.key,
            label: paymentLabel(e.key, t, entries),
            icon: paymentIcon(e.key, entries),
            sub: e.currency ?? undefined,
            onPress: () => toggle(e.key),
            dissolveId: dustId(e.key),
            open: open === e.key,
            below: panel(e.key),
            end: <IconButton name="trash-outline" color={c.danger} onPress={() => remove(e.key)} label={t('payment.deleteA11y', { name: paymentLabel(e.key, t, entries) })} />,
          }))}
          onChange={(keys) => commit(reorderPayments(live.current, keys))}
        />
      ) : null}

      {/* Add: a faint dashed row like the ones above; opens its field in place */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: adding }}
        onPress={() => {
          tap();
          setAddError(null);
          setOpen(adding ? null : NEW);
        }}
        style={({ pressed }) => ({
          height: ROW,
          borderRadius: radius.md,
          borderWidth: 1.5,
          borderStyle: 'dashed',
          borderColor: c.border,
          backgroundColor: Platform.OS === 'web' ? 'rgba(127,127,127,0.04)' : 'transparent',
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingHorizontal: space.sm,
          opacity: pressed ? 0.6 : 0.85,
        })}
      >
        <View style={{ width: 40, alignItems: 'center' }}>
          <Ionicons name="add" size={22} color={c.primary} />
        </View>
        <Text muted style={{ flex: 1, fontWeight: '600' }}>
          {t('payment.addNew')}
        </Text>
        <Ionicons name={adding ? 'chevron-up' : 'chevron-down'} size={16} color={c.textMuted} style={{ marginEnd: space.sm }} />
      </Pressable>
      <Collapse open={adding}>
        <View style={{ gap: space.md, paddingTop: space.xs, paddingHorizontal: space.xs }}>
          {adding ? (
            <Field
              label={t('payment.addLabel')}
              value={newName}
              onChangeText={(v) => {
                setNewName(v);
                setAddError(null);
              }}
              placeholder={t('payment.addPlaceholder')}
              maxLength={PAYMENT_NAME_MAX}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={add}
              error={addError}
            />
          ) : null}
          <Button title={addTitle ?? t('payment.add')} icon="add" onPress={add} disabled={!newName.trim()} />
        </View>
      </Collapse>
    </View>
  );
}
