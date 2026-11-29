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
import { Button, Chip, Field, hitArea, Text, tap } from './primitives';

const dustId = (key: string) => `payment:${key}`;
/** The add row's own key for the open panel. */
const NEW = '\u0000new';
// Same height as the method rows (SortableList)
const ROW = 56;
/** The icon picker: this many equal cells a line, this much space around each. */
const ICON_COLS = 6;
const CELL_PAD = 3;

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
  /** A method was added (the form picks it), with the currency chosen for it. */
  onAdded?: (key: string, currency: string | null) => void;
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

  const commit = (next: PaymentEntry[]) => {
    if (blockedInDemo(qc)) return false;
    changes.setPaymentConfig(next);
    return true;
  };

  /** Opens a row's panel (or the add row's, empty), or closes it when it is open. */
  function toggle(key: string) {
    if (open === key) return setOpen(null);
    setOpen(key);
    const isNew = key === NEW;
    setName(isNew ? '' : paymentLabel(key, t, entries));
    setIcon(isNew ? paymentIcon(NEW) : paymentIcon(key, entries));
    setCurrency(isNew ? null : entries.find((e) => e.key === key)?.currency ?? null);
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
    const res = addPaymentEntry(entries, name, t);
    if (!res) {
      const own = active.filter((e) => !isBuiltinPayment(e.key)).length;
      return setNameError(own >= MAX_CUSTOM_PAYMENTS ? t('payment.addLimit', { count: MAX_CUSTOM_PAYMENTS }) : name.trim() ? t('payment.addInvalid') : t('payment.nameRequired'));
    }
    // With the icon and currency chosen in the same panel (a returning one keeps its name)
    const shown = paymentLabel(res.key, t, res.entries);
    if (!commit(editPaymentEntry(res.entries, res.key, { name: shown, icon, currency }, t))) return;
    setOpen(null);
    onAdded?.(res.key, currency);
  }

  // Icons offered: the method's own default first, then the common ones
  const iconChoices = (key: string) => [...new Set([paymentIcon(key === NEW ? '' : key), ...PAYMENT_ICONS])].slice(0, ICON_COLS * 2);

  // Currencies offered for a method: none, the trip's, shekel, dollar, euro (and the one it has)
  const currencyChoices = (key: string) => {
    const has = entries.find((e) => e.key === key)?.currency;
    return [...new Set([trip.default_currency, HOME_CURRENCY, 'USD', 'EUR', ...(has ? [has] : [])])];
  };

  // One panel for editing a row and for adding: name, icon, currency, Save / Cancel.
  // Raised like the app's open dropdowns (card surface, border, shadow).
  const panel = (key: string) => {
    const isNew = key === NEW;
    const save = () => (isNew ? add() : saveEdit(key));
    return (
      <View
        style={{
          marginTop: 6,
          padding: space.md,
          gap: space.md,
          backgroundColor: c.card,
          borderRadius: radius.lg,
          borderWidth: 1,
          borderColor: c.border,
          shadowColor: '#000',
          shadowOpacity: 0.12,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
          elevation: 4,
        }}
      >
        <Field
          label={t('payment.addLabel')}
          value={name}
          onChangeText={(v) => {
            setName(v);
            setNameError(null);
          }}
          placeholder={isNew ? t('payment.addPlaceholder') : undefined}
          maxLength={PAYMENT_NAME_MAX}
          autoFocus={isNew}
          returnKeyType="done"
          onSubmitEditing={save}
          error={nameError}
        />
        <View style={{ gap: space.sm }}>
          <Text variant="label" muted>
            {t('payment.icon')}
          </Text>
          {/* Equal square cells, ICON_COLS a line, edge to edge (left-aligned in both languages) */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', direction: 'ltr', marginHorizontal: -CELL_PAD } as object}>
            {iconChoices(key).map((em) => {
              const on = icon === em;
              return (
                <View key={em} style={{ width: `${100 / ICON_COLS}%`, padding: CELL_PAD }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={em}
                    accessibilityState={{ selected: on }}
                    onPress={() => {
                      tap();
                      setIcon(em);
                    }}
                    style={({ pressed }) => ({
                      aspectRatio: 1,
                      borderRadius: 12,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: on ? c.primarySoft : c.cardAlt,
                      borderWidth: 1.5,
                      borderColor: on ? c.primary : 'transparent',
                      opacity: pressed ? 0.75 : 1,
                    })}
                  >
                    <Text style={{ fontSize: 22, lineHeight: 28 }}>{em}</Text>
                  </Pressable>
                </View>
              );
            })}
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
        <View style={{ gap: space.sm }}>
          <Button title={isNew ? addTitle ?? t('payment.add') : t('common.save')} icon={isNew ? 'add' : undefined} onPress={save} disabled={isNew && !name.trim()} />
          <Button title={t('common.cancel')} variant="secondary" onPress={() => setOpen(null)} />
        </View>
      </View>
    );
  };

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
            // Set in from the row's edge, like the delete icons in Settings' lists
            end: (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('payment.deleteA11y', { name: paymentLabel(e.key, t, entries) })}
                onPress={() => remove(e.key)}
                style={[hitArea(18), { marginStart: space.xs, marginEnd: space.sm }]}
              >
                <Ionicons name="trash-outline" size={18} color={c.danger} />
              </Pressable>
            ),
          }))}
          onChange={(keys) => commit(reorderPayments(live.current, keys))}
        />
      ) : null}

      {/* Add: a faint dashed row like the ones above; opens the same panel in place */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: adding }}
        onPress={() => {
          tap();
          toggle(NEW);
        }}
        style={({ pressed }) => ({
          height: ROW,
          borderRadius: radius.md,
          borderWidth: 1.5,
          borderStyle: 'dashed',
          borderColor: c.textMuted,
          backgroundColor: Platform.OS === 'web' ? 'rgba(127,127,127,0.05)' : 'transparent',
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingHorizontal: space.sm,
          opacity: pressed ? 0.6 : 0.9,
        })}
      >
        <View style={{ width: 40, alignItems: 'center' }}>
          <Ionicons name="add" size={22} color={c.primary} />
        </View>
        <Text muted style={{ flex: 1, fontWeight: '600' }}>
          {t('payment.addNew')}
        </Text>
      </Pressable>
      <Collapse open={adding}>{panel(NEW)}</Collapse>
    </View>
  );
}
