import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useQueries } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { fetchRates, keys, uploadReceiptBlob } from '@/api/queries';
import { useTripData } from '@/hooks/useTripData';
import { useT } from '@/i18n';
import { categoryLabel } from '@/lib/categories';
import { getCurrency, HOME_CURRENCY } from '@/lib/currencies';
import { rememberSplit } from '@/lib/lastSplit';
import { formatMoney, parseAmount } from '@/lib/money';
import { goBack } from '@/lib/nav';
import { activePayments, lastPaymentFor, paymentEntries, paymentLabel } from '@/lib/payments';
import type { Booking } from '@/lib/booking';
import { draftHome, draftToSaveInput, enrichCandidates, type SmartDraft } from '@/lib/smartImport';
import { payerOrder } from '@/lib/split';
import { dayKey } from '@/lib/stats';
import { countryForCurrency, meetsVatMinimum } from '@/lib/taxFree';
import { useUserId } from '@/providers/AuthProvider';
import { useOutbox } from '@/store/outbox';
import { cachedRatesFor, usePrefs } from '@/store/prefs';
import { useSmartImports } from '@/store/smartImports';
import { radius, space, useColors } from '@/theme';
import { CategoryIcon } from '@/ui/CategoryIcon';
import { useConfetti } from '@/ui/Confetti';
import { CurrencyPicker } from '@/ui/CurrencyPicker';
import { DateField } from '@/ui/DateField';
import { confirmDialog } from '@/ui/Dialog';
import { Sheet } from '@/ui/Sheet';
import { Button, Card, Chip, EmptyState, Field, IconButton, Row, Screen, Segmented, Text, tap } from '@/ui/primitives';
import type { Category, Member, RatesSnapshot, Trip } from '@/types/db';

/** A flight or hotel found in the source: its main details, editable (kept on the expense). */
function BookingFields({ booking: b, onChange }: { booking: Booking; onChange: (b: Booking | null) => void }) {
  const c = useColors();
  const { t } = useT();
  const set = (patch: Record<string, string>) => onChange({ ...b, ...patch } as Booking);
  const half = { flex: 1, minWidth: 120 };
  return (
    <View style={{ gap: space.sm, padding: space.sm, borderRadius: radius.md, backgroundColor: c.primarySoft }}>
      <Row gap={space.sm}>
        <Text style={{ fontWeight: '700', flex: 1 }}>
          {b.kind === 'flight' ? `✈️ ${t('booking.flight')}` : `🏨 ${t('booking.hotel')}`}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t('booking.remove')} hitSlop={8} onPress={() => onChange(null)}>
          <Ionicons name="close" size={18} color={c.textMuted} />
        </Pressable>
      </Row>
      {b.kind === 'flight' ? (
        <Row gap={space.sm} style={{ flexWrap: 'wrap' }}>
          <View style={half}><Field label={t('booking.flightNumber')} value={b.flight_number ?? ''} onChangeText={(v) => set({ flight_number: v.toUpperCase() })} maxLength={8} autoCapitalize="characters" /></View>
          <View style={half}><Field label={t('booking.pnr')} value={b.pnr ?? ''} onChangeText={(v) => set({ pnr: v.toUpperCase() })} maxLength={20} autoCapitalize="characters" /></View>
          <View style={half}><Field label={t('booking.from')} value={b.origin_iata ?? ''} onChangeText={(v) => set({ origin_iata: v.toUpperCase() })} maxLength={3} autoCapitalize="characters" /></View>
          <View style={half}><Field label={t('booking.to')} value={b.destination_iata ?? ''} onChangeText={(v) => set({ destination_iata: v.toUpperCase() })} maxLength={3} autoCapitalize="characters" /></View>
        </Row>
      ) : (
        <Row gap={space.sm} style={{ flexWrap: 'wrap' }}>
          <View style={{ width: '100%' }}><Field label={t('booking.property')} value={b.property_name ?? ''} onChangeText={(v) => set({ property_name: v })} maxLength={100} /></View>
          <View style={half}><Field label={t('booking.checkIn')} value={b.check_in_date ?? ''} onChangeText={(v) => set({ check_in_date: v })} maxLength={10} placeholder="YYYY-MM-DD" /></View>
          <View style={half}><Field label={t('booking.checkOut')} value={b.check_out_date ?? ''} onChangeText={(v) => set({ check_out_date: v })} maxLength={10} placeholder="YYYY-MM-DD" /></View>
          <View style={{ width: '100%' }}><Field label={t('booking.confirmation')} value={b.confirmation_code ?? ''} onChangeText={(v) => set({ confirmation_code: v })} maxLength={20} /></View>
        </Row>
      )}
    </View>
  );
}

/** Step 2 of Smart import: check the expenses found, then add them all. */
export default function SmartImportReview() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const { t, lang } = useT();
  const data = useTripData();
  const { trip, members, me, memberById, categories, allCategories } = data;
  const userId = useUserId();
  const loaded = useSmartImports((s) => s.loaded);
  const rec = useSmartImports((s) => s.records.find((r) => r.id === id));
  const lastPayer = usePrefs((s) => (trip ? s.lastPayer[trip.id] : undefined));
  const lastSplit = usePrefs((s) => (trip ? s.lastSplit[trip.id] : undefined));
  const lastPayment = usePrefs((s) => (trip ? lastPaymentFor(s.lastPayment, s.lastPaymentAny, trip.id, trip.payment_methods ?? [], activePayments(paymentEntries(trip)).map((e) => e.key)) : null));
  const cachedRates = usePrefs((s) => s.rates);
  const noteLastUsed = usePrefs((s) => s.noteLastUsed);

  const [drafts, setDrafts] = useState<SmartDraft[] | null>(null);
  const [saveReceipts, setSaveReceipts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currencyFor, setCurrencyFor] = useState<string | null>(null);
  const [categoryFor, setCategoryFor] = useState<string | null>(null);

  // Fill in what the parser couldn't tell, once the trip and the import are here
  useEffect(() => {
    if (drafts || !trip || !rec?.parsed_expenses || !categories.length) return;
    setDrafts(
      enrichCandidates(rec.parsed_expenses, {
        members,
        defaultCurrency: trip.default_currency,
        todayIso: dayKey(new Date(), trip.timezone),
        lastPayer,
        lastSplit,
        categoryIds: new Set(categories.map((x) => x.id)),
        fallbackCategoryId: categories.find((x) => x.key === 'other')?.id ?? categories[categories.length - 1].id,
      }),
    );
  }, [drafts, trip, rec, categories, members, lastPayer, lastSplit]);

  // Rates for every date in the list (saved copy when offline)
  const dates = useMemo(() => [...new Set((drafts ?? []).map((d) => d.date))].sort(), [drafts]);
  const rateQueries = useQueries({
    queries: dates.map((date) => ({ queryKey: keys.rates(date), queryFn: () => fetchRates(date), staleTime: 30 * 60_000, retry: 1 })),
  });
  const snapshotFor = (date: string): RatesSnapshot | null => {
    const q = rateQueries[dates.indexOf(date)];
    return (q?.data as RatesSnapshot | undefined) ?? cachedRatesFor(cachedRates, date);
  };

  if (!trip) return null;
  const update = (key: string, patch: Partial<SmartDraft>) =>
    setDrafts((list) => list?.map((d) => (d.key === key ? { ...d, ...patch } : d)) ?? null);
  const removeDraft = (key: string) => setDrafts((list) => list?.filter((d) => d.key !== key) ?? null);

  async function clearImport() {
    const ok = await confirmDialog(t('smartImport.clear'), t('smartImport.clearConfirm'), t('smartImport.discard'), t('common.cancel'));
    if (!ok) return;
    if (rec) await useSmartImports.getState().remove(rec.id);
    goBack('/');
  }

  const header = (
    <Row style={{ justifyContent: 'space-between' }}>
      <IconButton name={lang === 'he' ? 'arrow-forward' : 'arrow-back'} label={t('smartImport.back')} onPress={() => goBack('/')} />
      {rec ? (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={clearImport} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6 }}>
          <Ionicons name="trash-outline" size={18} color={c.danger} />
          <Text variant="label" color={c.danger}>
            {t('smartImport.clear')}
          </Text>
        </Pressable>
      ) : null}
    </Row>
  );

  if (loaded && (!rec || rec.status !== 'ready_for_review'))
    return (
      <Screen>
        {header}
        <EmptyState emoji="✨" title={t('smartImport.gone')} />
      </Screen>
    );
  if (!drafts) return <Screen>{header}</Screen>;

  const images = rec?.compressed_images ?? [];
  const minorOf = (d: SmartDraft) => {
    const v = parseAmount(d.amountText, d.currency);
    return v != null && v > 0 ? v : null;
  };
  const allValid = drafts.length > 0 && drafts.every((d) => minorOf(d) != null && d.title.trim() && draftHome(minorOf(d)!, d, { snapshot: snapshotFor(d.date), paymentMethod: lastPayment, trip, me, memberById }));

  async function commit() {
    if (!trip || !rec || !drafts || busy) return;
    if (!allValid) return setError(t('smartImport.invalidAmount'));
    if (saveReceipts && images.length && !onlineManager.isOnline()) return setError(t('smartImport.receiptsOffline'));
    setError(null);
    setBusy(true);
    try {
      // Each screenshot is uploaded once; every expense from it points to the same file
      const paths: (string | null)[] = [];
      if (saveReceipts && images.length) {
        const used = new Set(drafts.map((d) => (d.imageIndex != null && d.imageIndex < images.length ? d.imageIndex : 0)));
        for (let i = 0; i < images.length; i++) paths.push(used.has(i) ? await uploadReceiptBlob(trip.id, images[i]) : null);
      }
      const now = new Date().toISOString();
      const add = useOutbox.getState().add;
      for (const d of drafts) {
        const clientId = Crypto.randomUUID();
        const receiptPath = paths.length ? paths[d.imageIndex != null && d.imageIndex < paths.length ? d.imageIndex : 0] : null;
        const payload = draftToSaveInput(d, minorOf(d)!, { clientId, trip, members, me, memberById, snapshot: snapshotFor(d.date), paymentMethod: lastPayment, receiptPath });
        // On the list at once; the offline queue sends them (now, or when back online)
        if (payload) add({ clientId, tripId: trip.id, createdBy: userId ?? '', queuedAt: now, payload });
      }
      const last = drafts[drafts.length - 1];
      if (members.length > 1 && last) {
        const ids = members.map((m) => m.id);
        noteLastUsed(trip.id, last.payerId, last.split === 'personal' && last.payerId ? { type: 'personal', memberId: last.payerId } : rememberSplit({ type: 'equal', memberIds: ids }, ids));
      }
      // Done with it: the screenshots are dropped from the device (kept only if uploaded as receipts)
      await useSmartImports.getState().remove(rec.id);
      useConfetti.getState().fire();
      goBack('/expenses');
    } catch (e) {
      setError(t(`errors.${(e as Error)?.message?.includes('network') ? 'network' : 'unknown'}`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Screen contentStyle={{ paddingBottom: 140 }}>
        {header}
        <Text variant="title">✨ {t('smartImport.found', { count: drafts.length })}</Text>

        {drafts.map((d) => (
          <DraftCard
            key={d.key}
            d={d}
            trip={trip}
            members={members}
            me={me}
            memberById={memberById}
            category={allCategories.find((x) => x.id === d.categoryId) ?? null}
            snapshot={snapshotFor(d.date)}
            paymentMethod={lastPayment}
            onChange={(patch) => update(d.key, patch)}
            onRemove={() => removeDraft(d.key)}
            onPickCurrency={() => setCurrencyFor(d.key)}
            onPickCategory={() => setCategoryFor(d.key)}
          />
        ))}
      </Screen>

      <View style={{ position: 'absolute', start: 0, end: 0, bottom: 0, padding: space.lg, paddingBottom: space.xl, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.border, gap: space.sm }}>
        {/* Screenshots sent: keep them as the expenses' receipts? (No unless chosen) */}
        {images.length ? (
          <Row gap={space.md}>
            <Text style={{ flex: 1, fontWeight: '600' }}>{t('smartImport.saveReceipts')}</Text>
            <View style={{ width: 150 }}>
              <Segmented
                options={[
                  { value: 'yes', label: t('common.yes') },
                  { value: 'no', label: t('common.no') },
                ]}
                value={saveReceipts ? 'yes' : 'no'}
                onChange={(v) => setSaveReceipts(v === 'yes')}
              />
            </View>
          </Row>
        ) : null}
        {error ? <Text color={c.danger}>{error}</Text> : null}
        <Button title={t('smartImport.commit', { count: drafts.length })} icon="checkmark-done" onPress={commit} loading={busy} disabled={!drafts.length} />
      </View>

      <CurrencyPicker
        visible={!!currencyFor}
        value={drafts.find((d) => d.key === currencyFor)?.currency ?? trip.default_currency}
        onSelect={(code) => {
          if (currencyFor) update(currencyFor, { currency: code, guessed: { ...drafts.find((d) => d.key === currencyFor)!.guessed, currency: false } });
          setCurrencyFor(null);
        }}
        onClose={() => setCurrencyFor(null)}
      />
      <Sheet visible={!!categoryFor} onClose={() => setCategoryFor(null)} title={t('form.category')}>
        <View style={{ padding: space.lg, flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {categories.map((cat) => (
            <Chip
              key={cat.id}
              label={categoryLabel(cat, t)}
              icon={<CategoryIcon category={cat} size={16} />}
              color={cat.color}
              selected={drafts.find((d) => d.key === categoryFor)?.categoryId === cat.id}
              onPress={() => {
                if (categoryFor) update(categoryFor, { categoryId: cat.id });
                setCategoryFor(null);
              }}
            />
          ))}
        </View>
      </Sheet>
    </View>
  );
}

function DraftCard({
  d,
  trip,
  members,
  me,
  memberById,
  category,
  snapshot,
  paymentMethod,
  onChange,
  onRemove,
  onPickCurrency,
  onPickCategory,
}: {
  d: SmartDraft;
  trip: Trip;
  members: Member[];
  me: Member | null;
  memberById: Map<string, Member>;
  category: Category | null;
  snapshot: RatesSnapshot | null;
  paymentMethod: string | null;
  onChange: (patch: Partial<SmartDraft>) => void;
  onRemove: () => void;
  onPickCurrency: () => void;
  onPickCategory: () => void;
}) {
  const c = useColors();
  const { t, lang } = useT();
  const cur = getCurrency(d.currency);
  const amountMinor = parseAmount(d.amountText, d.currency);
  const home = amountMinor != null && amountMinor > 0 ? draftHome(amountMinor, d, { snapshot, paymentMethod, trip, me, memberById }) : null;
  const country = countryForCurrency(d.currency, trip.countries ?? []);
  const vatOk = category?.key === 'shopping' && meetsVatMinimum({ amountMinor, currency: d.currency, minorUnits: cur.minor_units, country });
  const warn = c.warning;
  const flagged = (on: boolean) => (on ? { borderWidth: 1.5, borderColor: warn, borderRadius: radius.md } : null);
  const [y, m, day] = d.date.split('-').map(Number);

  return (
    <Card style={d.needsReview ? { borderWidth: 1.5, borderColor: warn + 'AA' } : undefined}>
      <View style={{ gap: space.md }}>
        <Row gap={space.sm}>
          {d.needsReview ? (
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Ionicons name="alert-circle" size={16} color={warn} />
              <Text variant="caption" color={warn} style={{ flex: 1, fontWeight: '600' }}>
                {d.reviewReason || t('smartImport.needsReview')}
              </Text>
            </View>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          <Pressable accessibilityRole="button" accessibilityLabel={t('smartImport.remove')} hitSlop={8} onPress={onRemove} style={{ padding: 4 }}>
            <Ionicons name="close-circle-outline" size={22} color={c.textMuted} />
          </Pressable>
        </Row>

        <Field label={t('smartImport.titleLabel')} value={d.title} onChangeText={(v) => onChange({ title: v })} maxLength={120} />
        {d.booking ? <BookingFields booking={d.booking} onChange={(booking) => onChange({ booking })} /> : null}
        {/* Someone outside the trip paid, or was paid for: kept in the expense's notes */}
        {d.notes ? (
          <Field label={t('form.notes')} value={d.notes} onChangeText={(v) => onChange({ notes: v })} multiline maxLength={1000} style={{ minHeight: 44, textAlignVertical: 'top' }} />
        ) : null}

        <Row gap={space.sm} align="flex-end">
          <View style={[{ flex: 1 }]}>
            <Field
              label={t('smartImport.amountLabel')}
              value={d.amountText}
              onChangeText={(v) => onChange({ amountText: v })}
              keyboardType="decimal-pad"
              amountDecimals={cur.minor_units}
              error={amountMinor == null || amountMinor <= 0 ? ' ' : null}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              tap();
              onPickCurrency();
            }}
            style={[
              { height: 48, paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: c.cardAlt, flexDirection: 'row', alignItems: 'center', gap: 4 },
            ]}
          >
            <Text style={{ fontWeight: '700' }}>{d.currency}</Text>
            <Ionicons name="chevron-down" size={14} color={c.textMuted} />
          </Pressable>
        </Row>

        <Row gap={space.sm} style={{ flexWrap: 'wrap' }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              tap();
              onPickCategory();
            }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: space.md, borderRadius: 999, backgroundColor: (category?.color ?? c.textMuted) + '22' }}
          >
            <CategoryIcon category={category} size={16} />
            <Text style={{ fontWeight: '600' }}>{categoryLabel(category, t)}</Text>
            <Ionicons name="chevron-down" size={14} color={c.textMuted} />
          </Pressable>
          <View style={[{ padding: 2 }, flagged(d.guessed.date)]}>
            <DateField
              value={new Date(y, m - 1, day, 12)}
              onChange={(dt) => onChange({ date: `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`, guessed: { ...d.guessed, date: false } })}
            />
          </View>
        </Row>
        {d.guessed.date ? (
          <Text variant="caption" color={warn}>
            {t('smartImport.guessedDate')}
          </Text>
        ) : null}

        {members.length > 1 ? (
          <View style={{ gap: space.sm }}>
            <Text variant="label" muted>
              {t('smartImport.payer')}
            </Text>
            <Row gap={space.xs} style={{ flexWrap: 'wrap' }}>
              {payerOrder(members, me?.id).map((mem) => (
                <Chip
                  key={mem.id}
                  label={mem.display_name}
                  color={mem.color}
                  selected={d.payerId === mem.id}
                  onPress={() => onChange({ payerId: mem.id, guessed: { ...d.guessed, payer: false } })}
                />
              ))}
              <Chip label={t('smartImport.joint')} icon="👥" selected={d.payerId === null} onPress={() => onChange({ payerId: null, split: 'equal', guessed: { ...d.guessed, payer: false } })} />
            </Row>
            {d.payerId ? (
              <Segmented
                options={[
                  { value: 'equal', label: t('smartImport.splitEqual') },
                  { value: 'personal', label: t('smartImport.splitPersonal') },
                ]}
                value={d.split}
                onChange={(split) => onChange({ split, guessed: { ...d.guessed, payer: false } })}
              />
            ) : null}
          </View>
        ) : null}

        <View style={{ gap: 4, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: c.border }}>
          <Row style={{ justifyContent: 'space-between' }}>
            {home ? (
              <Text variant="h2">{formatMoney(home.homeMinor, HOME_CURRENCY, { lang })}</Text>
            ) : amountMinor ? (
              <Text variant="caption" color={warn} style={{ flex: 1 }}>
                {t('smartImport.noRate', { currency: d.currency })}
              </Text>
            ) : (
              <View />
            )}
            {vatOk || d.taxFree ? (
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: d.taxFree }}
                onPress={() => {
                  tap();
                  onChange({ taxFree: !d.taxFree });
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: d.taxFree ? c.success : c.success + '1F' }}
              >
                <Ionicons name={d.taxFree ? 'checkmark' : 'pricetag-outline'} size={13} color={d.taxFree ? '#fff' : c.success} />
                <Text variant="caption" color={d.taxFree ? '#fff' : c.success} style={{ fontWeight: '700' }}>
                  {d.taxFree ? t('smartImport.taxFreeBadge') : t('smartImport.taxFreePossible')}
                </Text>
              </Pressable>
            ) : null}
          </Row>
          {/* The payment method of the last expense saved (like a new expense in the form) */}
          {paymentMethod || (home && home.feePct > 0) ? (
            <Text variant="caption" muted>
              {[paymentMethod ? paymentLabel(paymentMethod, t, paymentEntries(trip)) : null, home && home.feePct > 0 ? t('smartImport.fee', { pct: home.feePct }) : null].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
        </View>
      </View>
    </Card>
  );
}
