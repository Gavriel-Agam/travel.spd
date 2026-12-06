import { useRefreshAll } from '@/hooks/useRefreshAll';
import { PasskeysCard } from '@/ui/Passkeys';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { goBack } from '@/lib/nav';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApplePayMark, useApplePayColors } from '@/ui/ApplePayMark';
import { Image, Linking, Platform, Pressable, Share, View, type ScrollViewInstance } from 'react-native';
import { inviteLink, sitePage, whatsappUrl } from '@/lib/inviteLink';
import { versionLabel } from '@/lib/version';
import { DropdownButton, type MenuItem } from '@/ui/Dropdown';
import { Topbar } from '@/ui/Topbar';
import { ImportBadge } from '@/ui/ImportBadge';
import { SmartImportSheet } from '@/ui/SmartImportSheet';
import { smartImportBadge, useSmartImports } from '@/store/smartImports';
import * as ImagePicker from 'expo-image-picker';
import { removeMemberPhoto, removeTripCover, uploadMemberPhoto, uploadTripCover, useDeleteTrip, useInviteCode, useRemoveMember, useTripChanges, useTrips } from '@/api/queries';
import { errorCode } from '@/lib/supabase';
import { TRIP_THEMES, type TripTheme } from '@/palette';
import { useTripLook } from '@/store/tripLook';
import { useTripData } from '@/hooks/useTripData';
import { applyDirection, initI18n, useT, type Lang } from '@/i18n';
import { currencyName, getCurrency, HOME_CURRENCY } from '@/lib/currencies';
import { canvasToJpegUrl } from '@/lib/image';
import { groupThousands } from '@/lib/amountInput';
import { minorToInput, parseAmount } from '@/lib/money';
import { useAuth, useUserId } from '@/providers/AuthProvider';
import { useExitDemo } from '@/hooks/useExitDemo';
import { useSignOut } from '@/hooks/useSignOut';
import { blockedInDemo } from '@/lib/demoPrompt';
import { seedDemo } from '@/lib/demoSeed';
import i18n from '@/i18n';
import { useIsDemo, usePrefs } from '@/store/prefs';
import { useScrollTopOnTabTap } from '@/store/tabTap';
import { MEMBER_COLORS, radius, space, useColorMode, useColors } from '@/theme';
import { confirmDialog, showDialog } from '@/ui/Dialog';
import { CurrencyPicker } from '@/ui/CurrencyPicker';
import { DateField } from '@/ui/DateField';
import { ImageCropper } from '@/ui/ImageCropper';
import { Sheet } from '@/ui/Sheet';
import { SettingsGroup } from '@/ui/SettingsGroup';
import { Avatar, Button, Card, Chip, Divider, Field, hitArea, inputSurface, ListRow, Row, Screen, Text, Toggle, type IconName } from '@/ui/primitives';
import { CountryPicker } from '@/ui/CountryPicker';
import { countryFlag, countryName } from '@/lib/countries';
import { feeFromInput, feeToInput, memberFeePct, vatRule } from '@/lib/taxFree';
import { UploadZone } from '@/ui/UploadZone';
import { SwipeRow } from '@/ui/SwipeRow';
import { Collapse } from '@/ui/Collapse';
import { PalmIcon } from '@/ui/PalmIcon';
import type { Trip } from '@/types/db';

const LANGS: { value: Lang; label: string }[] = [
  { value: 'he', label: 'עברית' },
  { value: 'en', label: 'English' },
];

function isoDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export type SettingsSection = 'trips' | 'trip' | 'members' | 'import' | 'prefs' | 'legal';
export const SETTINGS_SECTIONS: SettingsSection[] = ['trips', 'trip', 'members', 'import', 'prefs', 'legal'];

/**
 * Settings. The tab shows your profile (photo and name, like WhatsApp) and a
 * short list of categories; each category opens its own page (settings/[section]).
 */
export function SettingsScreen({ section }: { section?: SettingsSection }) {
  const { t, lang } = useT();
  const refreshAll = useRefreshAll();
  const saveLocation = usePrefs((s) => s.saveLocation);
  const setSaveLocation = usePrefs((s) => s.setSaveLocation);
  const c = useColors();
  const applePay = useApplePayColors();
  const { trip, members, me, budgets } = useTripData();
  const trips = useTrips();
  const invite = useInviteCode(trip && !trip.shared ? trip.id : undefined);
  // Trip settings, colour, budget and your name: shown at once, sent when there is a connection (also offline)
  const changes = useTripChanges(trip?.id ?? '');
  const totalBudget = budgets.find((b) => b.scope === 'total')?.amount_ils_minor ?? null;
  const removeMember = useRemoveMember(trip?.id ?? '');
  const userId = useUserId();
  const deleteTrip = useDeleteTrip();
  const setLang = usePrefs((s) => s.setLang);
  const setActiveTrip = usePrefs((s) => s.setActiveTrip);
  const queryClient = useQueryClient();
  const isAnonymous = useAuth().session?.user.is_anonymous ?? false;
  const demo = useIsDemo();
  const exitDemo = useExitDemo();
  const signOut = useSignOut();
  const isCreator = !!trip && !trip.shared && !demo && trip.created_by === userId;
  const [edit, setEdit] = useState<null | 'trip' | 'me'>(null);
  // Trip settings: one section of it (a row on the Trip page), or all four (opened from a link)
  const [group, setGroup] = useState<TripGroup | null>(null);
  // Settings › Trips opens in place, under its row
  const [tripsOpen, setTripsOpen] = useState(false);
  const scrollRef = useRef<ScrollViewInstance>(null);
  useScrollTopOnTabTap(section ? 'settings-sub' : 'settings', scrollRef);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState<null | 'code' | 'message'>(null);
  // Light / dark: a switch row on the main list (remembered on this device)
  const colorMode = useColorMode();
  const themeMode = usePrefs((st) => st.themeMode);
  const setThemeMode = usePrefs((s) => s.setThemeMode);
  // Smart import opens its sheet from its row; a waiting import shows a badge there
  const [importOpen, setImportOpen] = useState(false);
  const importBadge = useSmartImports((s) => smartImportBadge(s.records, trip?.id));
  const [hasDates, setHasDates] = useState(false);
  const [start, setStart] = useState(new Date());
  const [end, setEnd] = useState(new Date());
  const [currency, setCurrency] = useState('THB');
  const [themeColor, setThemeColor] = useState<TripTheme>('blue');
  // Total trip budget in shekels, as typed; empty = no budget
  const [budgetText, setBudgetText] = useState('');
  // Card foreign-transaction fee (%) as typed, and the trip's destinations (VAT refund rules)
  const [feeText, setFeeText] = useState('');
  const [countries, setCountries] = useState<string[]>([]);
  const [pickCountries, setPickCountries] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  // A picked profile photo waiting to be cropped (browser)
  const [cropUri, setCropUri] = useState<string | null>(null);
  const coverUrl = useTripLook((s) => s.coverUrl);
  const [pickCurrency, setPickCurrency] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  /** Opens Trip settings (one section, or all of them) with the trip's current values. */
  function openTripEdit(only: TripGroup | null = null) {
    if (!trip) return;
    setGroup(only);
    setText(trip.name);
    setHasDates(!!trip.start_date);
    setStart(trip.start_date ? new Date(trip.start_date + 'T12:00:00') : new Date());
    setEnd(trip.end_date ? new Date(trip.end_date + 'T12:00:00') : new Date(Date.now() + 14 * 86_400_000));
    setCurrency(trip.default_currency);
    setThemeColor((trip.theme_color as TripTheme | null) ?? 'blue');
    setBudgetText(totalBudget ? groupThousands(minorToInput(totalBudget, HOME_CURRENCY)) : '');
    setFeeText(feeToInput(memberFeePct(me, trip)));
    setCountries(trip.countries ?? []);
    setFormError(null);
    setEdit('trip');
  }
  // Opened from Home's "No budget set" link: straight to Trip settings
  const { edit: editParam } = useLocalSearchParams<{ edit?: string }>();
  useEffect(() => {
    if (editParam !== 'trip' || !trip) return;
    openTripEdit();
    router.setParams({ edit: undefined });
  }, [editParam, trip?.id]);

  /**
   * Swipe › Delete on a trip. Its creator is asked to confirm, then the trip
   * and everything in it is deleted for everyone. Anyone else is told that
   * only the creator can delete it.
   */
  async function askDeleteTrip(tr: Trip) {
    if (blockedInDemo(queryClient)) return;
    if (tr.created_by !== userId) {
      showDialog(t('settings.deleteTripOnlyCreator'), t('settings.deleteTripOnlyCreatorBody'));
      return;
    }
    if (!onlineManager.isOnline()) {
      showDialog(t('settings.deleteTrip'), t('settings.deleteTripOffline'));
      return;
    }
    const yes = await confirmDialog(t('settings.deleteTripConfirm'), t('settings.deleteTripBody', { name: tr.name }), t('common.delete'), t('common.cancel'), true);
    if (!yes) return;
    try {
      await deleteTrip.mutateAsync(tr.id);
    } catch (e) {
      showDialog(t('errors.title'), t(`errors.${errorCode(e)}`, { defaultValue: t('errors.unknown') }));
    }
  }

  if (!trip) return null;

  function openMe() {
    if (!me) return;
    setText(me.display_name);
    setEdit('me');
  }

  async function pickCover() {
    if (!trip || blockedInDemo(queryClient)) return;
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (res.canceled || !res.assets[0]) return;
    await saveCover(res.assets[0].uri);
  }

  async function saveCover(uri: string) {
    if (!trip || blockedInDemo(queryClient)) return;
    setCoverBusy(true);
    setFormError(null);
    try {
      await uploadTripCover(trip.id, uri, trip.cover_path);
      await queryClient.invalidateQueries({ queryKey: ['trips'] });
    } catch (e) {
      setFormError(t(`errors.${errorCode(e)}`, { defaultValue: t('errors.unknown') }));
    } finally {
      setCoverBusy(false);
    }
  }

  async function pickMemberPhoto() {
    if (!trip || !me || blockedInDemo(queryClient)) return;
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8, allowsEditing: Platform.OS !== 'web', aspect: [1, 1] });
    if (res.canceled || !res.assets[0]) return;
    // Browser: crop and zoom first; the phone app's picker already did
    if (Platform.OS === 'web') return setCropUri(res.assets[0].uri);
    await saveMemberPhoto(res.assets[0].uri);
  }

  async function saveMemberPhoto(uri: string) {
    if (!trip || !me) return;
    setPhotoBusy(true);
    setFormError(null);
    try {
      await uploadMemberPhoto(trip.id, me.id, uri, me.photo_path);
      await queryClient.invalidateQueries({ queryKey: ['members', trip.id] });
    } catch (e) {
      setFormError(t(`errors.${errorCode(e)}`, { defaultValue: t('errors.unknown') }));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function dropMemberPhoto() {
    if (!trip || !me?.photo_path || blockedInDemo(queryClient)) return;
    setPhotoBusy(true);
    try {
      await removeMemberPhoto(me.id, me.photo_path);
      await queryClient.invalidateQueries({ queryKey: ['members', trip.id] });
    } catch (e) {
      setFormError(t(`errors.${errorCode(e)}`, { defaultValue: t('errors.unknown') }));
    } finally {
      setPhotoBusy(false);
    }
  }

  // Settings › your photo › menu: Change (picker, then crop on the web) and Remove (back to your initial)
  const photoMenu: MenuItem[] = [
    { key: 'change', icon: 'image-outline', label: me?.photo_path ? t('settings.changePhoto') : t('settings.addPhoto'), disabled: photoBusy, onPress: () => void pickMemberPhoto() },
    ...(me?.photo_path ? [{ key: 'remove', icon: 'trash-outline' as const, label: t('settings.removeMyPhoto'), danger: true, disabled: photoBusy, onPress: () => void dropMemberPhoto() }] : []),
  ];

  async function dropCover() {
    if (!trip?.cover_path || blockedInDemo(queryClient)) return;
    setCoverBusy(true);
    try {
      await removeTripCover(trip.id, trip.cover_path);
      await queryClient.invalidateQueries({ queryKey: ['trips'] });
    } catch (e) {
      setFormError(t(`errors.${errorCode(e)}`, { defaultValue: t('errors.unknown') }));
    } finally {
      setCoverBusy(false);
    }
  }

  function changeLang(l: Lang) {
    setLang(l);
    initI18n(l);
    // The sample trip's names are written in the chosen language
    if (demo) seedDemo(queryClient, i18n.t);
    if (applyDirection(l)) showDialog(t('settings.language'), t('settings.languageRestart'));
  }

  async function removePartner(memberId: string, name: string) {
    if (blockedInDemo(queryClient)) return;
    const yes = await confirmDialog(
      t('settings.removeMemberTitle', { name }),
      t('settings.removeMemberBody', { name }),
      t('settings.removeMemberConfirm'),
      t('common.cancel'),
      true,
    );
    if (!yes) return;
    try {
      await removeMember.mutateAsync(memberId);
    } catch (e) {
      showDialog(t('errors.title'), t(`errors.${errorCode(e)}`, { defaultValue: t('errors.unknown') }));
    }
  }

  const inviteMessage = (code: string) => t('settings.inviteShare', { trip: trip.name, link: inviteLink(code), code });

  function whatsappInvite() {
    if (!invite.data) return;
    Linking.openURL(whatsappUrl(inviteMessage(invite.data))).catch(() => {});
  }

  /** Says what was copied in the invite row for a moment. */
  function flashCopied(what: 'code' | 'message') {
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  }

  async function copyInviteCode() {
    if (!invite.data) return;
    await Clipboard.setStringAsync(invite.data);
    flashCopied('code');
  }

  /** The phone's share sheet where there is one; otherwise the invite message is copied. */
  async function shareInvite() {
    if (!invite.data) return;
    const message = inviteMessage(invite.data);
    if (Platform.OS !== 'web') {
      await Share.share({ message });
      return;
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { share?: (d: { text: string }) => Promise<void> }) : null;
    if (nav?.share) {
      try {
        await nav.share({ text: message });
        return;
      } catch (e) {
        // Closed without sharing: nothing to do
        if ((e as { name?: string }).name === 'AbortError') return;
      }
    }
    await Clipboard.setStringAsync(message);
    flashCopied('message');
  }

  // One row with the + tile at the start, like New trip; a tap opens Copy code, WhatsApp, Share link.
  // In the Members card and in Trip settings › Participants (not in the shared MVP trip or the demo)
  const inviteRow =
    !trip.shared && !demo ? (
    <DropdownButton
      label={t('settings.invite')}
      minWidth={240}
      items={[
        { key: 'copy', icon: 'copy-outline', label: t('settings.inviteCopyCode'), disabled: !invite.data, onPress: () => void copyInviteCode() },
        { key: 'whatsapp', icon: 'logo-whatsapp', label: t('settings.inviteWhatsapp'), disabled: !invite.data, onPress: whatsappInvite },
        { key: 'share', icon: 'share-outline', label: t('settings.inviteShareLink'), disabled: !invite.data, onPress: () => void shareInvite() },
      ]}
      style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48 }}
    >
      {() => (
        <>
          {/* The same + tile at the start as every other "add" row (New trip, Join a trip) */}
          <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.cardAlt, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={copied ? 'checkmark' : 'add'} size={20} color={c.primary} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontWeight: '600' }}>{t('settings.invite')}</Text>
            <Text variant="caption" muted>
              {copied
                ? t(copied === 'code' ? 'settings.codeCopied' : 'settings.inviteCopied')
                : invite.data
                  ? t('settings.inviteCode', { code: invite.data })
                  : t('common.loading')}
            </Text>
          </View>
        </>
      )}
    </DropdownButton>
    ) : null;

  /** A legal page, in a new tab on the web. */
  function openPage(file: string) {
    const url = sitePage(file);
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
    else Linking.openURL(url).catch(() => {});
  }

  /** A category row on the main page: a coloured square icon, like the phone's own settings. */
  const categoryRow = (key: SettingsSection, icon: IconName | ReactNode, color: string, title: string, subtitle?: string) => (
    <ListRow
      key={key}
      icon={typeof icon === 'string' ? <Ionicons name={icon as IconName} size={20} color="#FFFFFF" /> : icon}
      iconBg={color}
      title={title}
      subtitle={subtitle}
      chevron
      onPress={() => router.push({ pathname: '/settings/[section]', params: { section: key } })}
    />
  );

  const tripRange =
    trip.start_date && trip.end_date
      ? t('stats.range', {
          from: new Date(trip.start_date + 'T12:00:00Z').toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
          to: new Date(trip.end_date + 'T12:00:00Z').toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
        })
      : undefined;

  // ------------------------------------------------------------ sections
  // `bg`: the surface the rows sit on (the swipe needs it to paint over the Delete button)
  const tripsList = (bg: string) => (
    <>
      {/* Swipe a trip (right in Hebrew) for Delete: the creator confirms, anyone else is told only the creator can */}
      {(trips.data ?? []).map((tr, i) => (
        <Fragment key={tr.id}>
        {/* A thin line between trips, so each one reads as its own row */}
        {i > 0 ? <View style={{ height: 1, backgroundColor: c.border, marginHorizontal: space.sm }} /> : null}
        <SwipeRow
          background={bg}
          style={{ borderRadius: radius.md }}
          actions={[
            {
              key: 'delete',
              icon: 'trash-outline',
              color: tr.created_by === userId ? c.danger : c.textFaint,
              label: t('common.delete'),
              onPress: () => void askDeleteTrip(tr),
            },
          ]}
        >
          {(guardTap) => (
            <ListRow
              icon={<Ionicons name={tr.id === trip.id ? 'radio-button-on' : 'radio-button-off'} size={20} color={c.primary} />}
              title={tr.name}
              subtitle={deleteTrip.isPending && deleteTrip.variables === tr.id ? t('common.loading') : undefined}
              onPress={guardTap(() => setActiveTrip(tr.id))}
            />
          )}
        </SwipeRow>
        </Fragment>
      ))}
      <Divider />
      <ListRow icon={<Ionicons name="add" size={20} color={c.primary} />} title={t('settings.newTrip')} onPress={() => !blockedInDemo(queryClient) && router.push('/onboarding/create')} />
      <ListRow icon={<Ionicons name="enter-outline" size={20} color={c.primary} />} title={t('settings.joinTrip')} onPress={() => !blockedInDemo(queryClient) && router.push('/onboarding/join')} />
    </>
  );
  const tripsCard = <Card style={{ gap: 0 }}>{tripsList(c.card)}</Card>;

  // Settings › Trips: the row opens the list in place (a chevron that turns), like a dropdown
  const tripsRow = (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('settings.trips')}, ${trip.name}`}
        accessibilityState={{ expanded: tripsOpen }}
        aria-expanded={tripsOpen}
        onPress={() => setTripsOpen((v) => !v)}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      >
        <Row gap={space.md} style={{ paddingVertical: 10 }}>
          <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: '#4F7CFF', alignItems: 'center', justifyContent: 'center' }}>
            <PalmIcon color="#FFFFFF" />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontWeight: '600' }} numberOfLines={1}>
              {t('settings.trips')}
            </Text>
            <Text variant="caption" muted numberOfLines={1}>
              {trip.name}
            </Text>
          </View>
          <Ionicons name={tripsOpen ? 'chevron-up' : 'chevron-down'} size={18} color={c.textFaint} />
        </Row>
      </Pressable>
      <Collapse open={tripsOpen}>
        <View style={{ marginTop: space.xs, padding: space.sm, borderRadius: radius.md, backgroundColor: c.cardAlt }}>{tripsList(c.cardAlt)}</View>
      </Collapse>
    </View>
  );

  const budgetLine = [trip.default_currency, totalBudget ? `${groupThousands(minorToInput(totalBudget, HOME_CURRENCY))} ₪` : null].filter(Boolean).join(' · ');
  const tripCard = (
    <Card style={{ gap: 0 }}>
      {/* The trip's four sections, each its own row (opens just that section) */}
      <ListRow icon={<Ionicons name="information-circle-outline" size={22} color={c.primary} />} title={t('tripSettings.general')} subtitle={tripRange ?? trip.name} chevron onPress={() => openTripEdit('general')} />
      <Divider />
      <ListRow
        icon={<Ionicons name="earth-outline" size={22} color={c.primary} />}
        title={t('tripSettings.destinations')}
        subtitle={(trip.countries ?? []).map((code) => countryName(code, lang)).join(', ') || undefined}
        chevron
        onPress={() => openTripEdit('destinations')}
      />
      <Divider />
      <ListRow icon={<Ionicons name="wallet-outline" size={22} color={c.primary} />} title={t('tripSettings.budget')} subtitle={budgetLine} chevron onPress={() => openTripEdit('budget')} />
      <Divider />
      <ListRow icon={<Ionicons name="people-outline" size={22} color={c.primary} />} title={t('tripSettings.participants')} subtitle={t('settings.membersCount', { count: members.length })} chevron onPress={() => openTripEdit('participants')} />
      <Divider />
      <ListRow icon={<Ionicons name="pricetags-outline" size={22} color={c.primary} />} title={t('categories.manage')} chevron onPress={() => router.push('/categories')} />
      <Divider />
      <ListRow icon={<Ionicons name="card-outline" size={22} color={c.primary} />} title={t('payment.manage')} chevron onPress={() => router.push('/payments')} />
    </Card>
  );

  const membersCard = (
    <Card>
      {members.map((m) => (
        <Row key={m.id} gap={space.md}>
          <Avatar name={m.display_name} color={m.color} photoPath={m.photo_path} size={40} />
          <Text style={{ flex: 1, fontWeight: '600' }}>
            {m.display_name}
            {m.id === me?.id ? ` (${t('common.you')})` : ''}
          </Text>
          {m.id === me?.id ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t('settings.editMyName')} onPress={openMe} style={hitArea(20)}>
              <Ionicons name="create-outline" size={20} color={c.primary} />
            </Pressable>
          ) : isCreator && m.user_id !== trip.created_by ? (
            // Trip creator only: remove a partner (the server checks this too)
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('settings.removeMember', { name: m.display_name })}
              onPress={() => removePartner(m.id, m.display_name)}
              disabled={removeMember.isPending}
              style={hitArea(18)}
            >
              <Ionicons name="trash-outline" size={18} color={c.danger} />
            </Pressable>
          ) : null}
        </Row>
      ))}
      {inviteRow ? (
        <>
          <Divider />
          {inviteRow}
        </>
      ) : null}
    </Card>
  );

  const importCard = (
    <Card style={{ gap: 0 }}>
      <ListRow icon={<ApplePayMark plain color={applePay.fg} />} iconBg={applePay.bg} title={t('ingestion.title')} subtitle={t('ingestion.rowHint')} chevron onPress={() => !blockedInDemo(queryClient) && router.push('/ingestion')} />
      <Divider />
      <ListRow icon={<Text style={{ fontSize: 20 }}>📄</Text>} title={t('statement.title')} subtitle={t('statement.rowHint')} chevron onPress={() => !blockedInDemo(queryClient) && router.push('/statement')} />
    </Card>
  );

  // The 40 px icon tile every settings row starts with (ListRow, category rows)
  const tile = (icon: IconName) => (
    <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.cardAlt, alignItems: 'center', justifyContent: 'center' }}>
      <Ionicons name={icon} size={20} color={c.primary} />
    </View>
  );

  const prefsCards = (
    <>
      {/* Language and saving the place: one card, rows like every other settings page */}
      <Card>
        <Row gap={space.md}>
          {tile('globe-outline')}
          <Text style={{ flex: 1, fontWeight: '600' }}>{t('settings.language')}</Text>
          <DropdownButton
            label={t('settings.language')}
            minWidth={180}
            items={LANGS.map((l) => ({ key: l.value, label: l.label, selected: lang === l.value, onPress: () => lang !== l.value && changeLang(l.value) }))}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: space.md, borderRadius: radius.md, backgroundColor: c.cardAlt }}
          >
            {(open) => (
              <>
                <Text style={{ fontWeight: '600' }}>{LANGS.find((l) => l.value === lang)?.label}</Text>
                <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={c.textMuted} />
              </>
            )}
          </DropdownButton>
        </Row>
        <Divider />
        {/* Save where new expenses are added (the phone's position and a place name) */}
        <Row gap={space.md}>
          {tile('location-outline')}
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontWeight: '600' }}>{t('location.setting')}</Text>
            <Text variant="caption" muted>
              {t('location.settingHint')}
            </Text>
          </View>
          <Toggle value={saveLocation} onValueChange={setSaveLocation} label={t('location.setting')} />
        </Row>
      </Card>

      {/* Face ID / passkey (only where supported and turned on) */}
      <PasskeysCard />
    </>
  );

  // Accessibility statement, Privacy Policy, Terms of Use (public pages next to the app)
  const legalCard = (
    <Card style={{ gap: 0 }}>
      <ListRow icon={<Ionicons name="accessibility-outline" size={20} color={c.primary} />} title={t('legal.accessibility')} chevron onPress={() => openPage('accessibility.html')} />
      <Divider />
      <ListRow icon={<Ionicons name="shield-checkmark-outline" size={20} color={c.primary} />} title={t('legal.privacy')} chevron onPress={() => openPage('privacy.html')} />
      <Divider />
      <ListRow icon={<Ionicons name="document-text-outline" size={20} color={c.primary} />} title={t('legal.terms')} chevron onPress={() => openPage('terms.html')} />
    </Card>
  );

  const sectionTitle: Record<SettingsSection, string> = {
    trips: t('settings.trips'),
    trip: t('settings.trip'),
    members: t('settings.members'),
    import: t('settings.import'),
    prefs: t('settings.prefs'),
    legal: t('legal.title'),
  };
  // The shared MVP trip has no trip list (a separate trip would be invisible to the partner)
  const view = section === 'trips' && trip.shared ? undefined : section;

  return (
    <Screen ref={scrollRef} onRefresh={refreshAll}>
      {view ? (
        <Topbar title={sectionTitle[view]} onBack={() => goBack('/settings')} />
      ) : (
        // No ⋮ here: everything it held (trip settings, legal pages, light / dark) is a row on this screen
        <Topbar title={t('settings.title')} />
      )}

      {view === 'trips' ? tripsCard : null}
      {view === 'trip' ? tripCard : null}
      {view === 'members' ? membersCard : null}
      {view === 'import' ? importCard : null}
      {view === 'prefs' ? prefsCards : null}
      {view === 'legal' ? legalCard : null}

      {!view ? (
        <>
          {/* Profile, like WhatsApp: your photo and name; tap to change them */}
          <Card onPress={me ? openMe : undefined} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <View accessibilityLabel={t('settings.memberPhoto')}>
              <Avatar name={me?.display_name ?? '?'} color={me?.color ?? c.primary} photoPath={me?.photo_path} size={64} />
              {me ? (
                <View style={{ position: 'absolute', bottom: -2, end: -2, width: 24, height: 24, borderRadius: 12, backgroundColor: c.primary, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: c.card }}>
                  <Ionicons name="camera" size={13} color={c.primaryText} />
                </View>
              ) : null}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text variant="h2" numberOfLines={1}>
                {me?.display_name ?? ''}
              </Text>
            </View>
            {me ? <Ionicons name={lang === 'he' ? 'chevron-back' : 'chevron-forward'} size={18} color={c.textFaint} /> : null}
          </Card>

          {/* Two groups: this trip's settings, then the app's own */}
          <SectionHeader title={t('settings.tripSection')} />
          <Card style={{ gap: 0, paddingVertical: space.sm }}>
            {!trip.shared ? tripsRow : null}
            {categoryRow('trip', 'briefcase', '#F59E0B', t('settings.tripRow'), tripRange)}
            {categoryRow('members', 'people', '#10B981', t('settings.members'), t('settings.membersCount', { count: members.length }))}
            <ListRow icon={<Ionicons name="checkbox" size={20} color="#FFFFFF" />} iconBg="#EC4899" title={t('checklist.title')} chevron onPress={() => router.push('/checklist')} />
            <ListRow
              icon={<Ionicons name="sparkles" size={20} color="#FFFFFF" />}
              iconBg="#8B5CF6"
              title={t('smartImport.title')}
              subtitle={importBadge ? undefined : t('settings.smartImportHint')}
              right={importBadge ? <ImportBadge status={importBadge} /> : undefined}
              chevron
              onPress={() => !blockedInDemo(queryClient) && setImportOpen(true)}
            />
          </Card>
          <SectionHeader title={t('settings.systemSection')} />
          <Card style={{ gap: 0, paddingVertical: space.sm }}>
            {categoryRow('import', <ApplePayMark plain color={applePay.fg} />, applePay.bg, t('settings.import'), t('settings.importHint'))}
            {/* Light, dark or the device's own setting (followed live until one is chosen) */}
            <DropdownButton
              label={t('settings.appearance')}
              minWidth={220}
              items={(['light', 'dark', null] as const).map((mode) => ({
                key: mode ?? 'system',
                icon: mode === 'light' ? 'sunny-outline' : mode === 'dark' ? 'moon-outline' : 'phone-portrait-outline',
                label: t(mode ? `home.menu.${mode}` : 'home.menu.system'),
                selected: themeMode === mode,
                onPress: () => setThemeMode(mode),
              }))}
            >
              {() => (
                <ListRow
                  icon={<Ionicons name={colorMode === 'dark' ? 'moon' : 'sunny'} size={20} color="#FFFFFF" />}
                  iconBg={colorMode === 'dark' ? '#334155' : '#F59E0B'}
                  title={t('settings.appearance')}
                  subtitle={t(themeMode ? `home.menu.${themeMode}` : 'home.menu.system')}
                  right={<Ionicons name="chevron-down" size={18} color={c.textFaint} />}
                />
              )}
            </DropdownButton>
            {categoryRow('prefs', 'options', '#64748B', t('settings.prefs'), t('settings.prefsHint'))}
            {categoryRow('legal', 'shield-checkmark', '#0EA5E9', t('legal.title'))}
          </Card>

          {/* Anonymous (MVP) devices would come back as a new traveller, so no sign-out */}
          {demo ? (
            <Button title={t('demo.exit')} variant="secondary" icon="exit-outline" onPress={exitDemo} />
          ) : !isAnonymous ? (
            <Button title={t('settings.signOut')} variant="danger" icon="log-out-outline" onPress={signOut} />
          ) : null}
          <Text variant="caption" faint center>
            {t('settings.version', { v: versionLabel() })}
          </Text>
        </>
      ) : null}

      <SmartImportSheet visible={importOpen} onClose={() => setImportOpen(false)} tripId={trip.id} />

      <Sheet visible={!!edit} onClose={() => setEdit(null)} title={edit === 'trip' ? (group ? t(`tripSettings.${group}`) : t('settings.tripDetails')) : t('settings.myName')}>
        <View style={{ padding: space.lg, gap: space.md }}>
          {edit === 'trip' ? (
            <>
              {/* Four groups, most used first: General, Destinations & VAT, Budget & currency, Participants */}
              {tripSection(group, 'general', 'information-circle-outline', t('tripSettings.general'), <>
                <Field label={t('settings.tripName')} value={text} onChangeText={setText} maxLength={80} outlined />
                <Row style={{ justifyContent: 'space-between' }}>
                  <Text variant="label" muted>
                    {t('settings.tripDates')}
                  </Text>
                  <Toggle value={hasDates} onValueChange={setHasDates} label={t('settings.tripDates')} />
                </Row>
                {hasDates ? (
                  <>
                    <Row style={{ justifyContent: 'space-between' }}>
                      <Text muted>{t('onboarding.startDate')}</Text>
                      <DateField value={start} onChange={setStart} outlined />
                    </Row>
                    <Row style={{ justifyContent: 'space-between' }}>
                      <Text muted>{t('onboarding.endDate')}</Text>
                      <DateField value={end} onChange={setEnd} minimumDate={start} outlined />
                    </Row>
                  </>
                ) : null}
                {/* Accent colour for this trip (both partners see it) */}
                <View style={{ gap: space.sm }}>
                  <Text variant="label" muted>
                    {t('settings.tripColor')}
                  </Text>
                  <Row style={{ flexWrap: 'wrap' }} gap={space.sm}>
                    {(Object.keys(TRIP_THEMES) as TripTheme[]).map((key) => (
                      <Pressable
                        key={key}
                        accessibilityRole="radio"
                        accessibilityLabel={t(`themes.${key}`)}
                        accessibilityState={{ selected: themeColor === key }}
                        onPress={() => setThemeColor(key)}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 22,
                          backgroundColor: TRIP_THEMES[key].light.primary,
                          borderWidth: 3,
                          borderColor: themeColor === key ? c.text : 'transparent',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {themeColor === key ? <Ionicons name="checkmark" size={18} color="#FFFFFF" /> : null}
                      </Pressable>
                    ))}
                  </Row>
                </View>
                {/* Trip photo: saved right away (not with Save), shown on Home and behind every screen */}
                <View style={{ gap: space.sm }}>
                  <Text variant="label" muted>
                    {t('settings.tripPhoto')}
                  </Text>
                  <UploadZone
                    title={trip.cover_path ? t('settings.changePhoto') : t('settings.addPhoto')}
                    onPress={pickCover}
                    onDropFile={(uri) => void saveCover(uri)}
                    busy={coverBusy}
                    compact
                  />
                  {trip.cover_path ? (
                    <Button title={t('settings.removePhoto')} icon="trash-outline" variant="danger" disabled={coverBusy} onPress={dropCover} />
                  ) : null}
                  {coverUrl ? <Image source={{ uri: coverUrl }} resizeMode="cover" style={{ width: '100%', height: 100, borderRadius: radius.md }} /> : null}
                </View>
              </>)}
              {tripSection(group, 'destinations', 'earth-outline', t('tripSettings.destinations'), <>
                {/* Destinations: the expense's location is picked from these, and they set the VAT refund rules */}
                <View style={{ gap: space.sm }}>
                  <Text variant="label" muted>
                    {t('taxFree.countries')}
                  </Text>
                  {countries.length ? (
                    <Row style={{ flexWrap: 'wrap' }} gap={6}>
                      {countries.map((code) => (
                        <Chip
                          key={code}
                          // A green check on destinations with a VAT refund
                          icon={
                            <Row gap={4}>
                              {vatRule(code) && !vatRule(code)!.noRefund ? <Ionicons name="checkmark-circle" size={15} color={c.success} accessibilityLabel={t('countries.hasRefund')} /> : null}
                              <Text style={{ fontSize: 15 }}>{countryFlag(code)}</Text>
                            </Row>
                          }
                          label={`${countryName(code, lang)}  ✕`}
                          selected
                          onPress={() => setCountries((list) => list.filter((x) => x !== code))}
                        />
                      ))}
                    </Row>
                  ) : null}
                  <Button title={t('countries.add')} icon="add" variant="secondary" onPress={() => setPickCountries(true)} />
                  <Text variant="caption" muted>
                    {t('taxFree.countriesHint')}
                  </Text>
                </View>
                <Field
                  label={t('taxFree.feeLabel')}
                  value={feeText}
                  onChangeText={(v) => setFeeText(v.replace(',', '.').replace(/[^\d.]/g, '').slice(0, 5))}
                  keyboardType="decimal-pad"
                  placeholder="0"
                  hint={t('taxFree.feeHint')}
                  outlined
                />
              </>)}
              {tripSection(group, 'budget', 'wallet-outline', t('tripSettings.budget'), <>
                <Pressable
                  onPress={() => setPickCurrency(true)}
                  accessibilityRole="button"
                  accessibilityLabel={t('settings.tripCurrency')}
                  aria-haspopup="dialog"
                  style={[{ borderRadius: radius.md, paddingHorizontal: space.md, minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: space.sm }, inputSurface(c)]}
                >
                  <Text variant="label" muted style={{ flex: 1 }}>
                    {t('settings.tripCurrency')}
                  </Text>
                  <Text style={{ fontSize: 20 }}>{getCurrency(currency).flag}</Text>
                  <Text style={{ fontWeight: '600' }}>
                    {currencyName(getCurrency(currency), lang)} · {currency}
                  </Text>
                  <Ionicons name="chevron-down" size={16} color={c.textMuted} />
                </Pressable>
                {/* The whole trip's budget in shekels (Home shows progress against it); empty = none */}
                <Field
                  label={members.length < 2 ? t('settings.tripBudgetSolo') : t('settings.tripBudget')}
                  value={budgetText}
                  onChangeText={setBudgetText}
                  amountDecimals={2}
                  keyboardType="decimal-pad"
                  placeholder={t('settings.tripBudgetPlaceholder')}
                  hint={members.length < 2 ? t('settings.tripBudgetHintSolo') : t('settings.tripBudgetHint')}
                  outlined
                />
              </>)}
              {tripSection(group, 'participants', 'people-outline', t('tripSettings.participants'), <>
                <Row style={{ flexWrap: 'wrap' }} gap={space.sm}>
                  {members.map((m) => (
                    <Row key={m.id} gap={6} style={{ backgroundColor: group ? c.cardAlt : c.card, borderRadius: 999, paddingVertical: 4, paddingStart: 4, paddingEnd: space.md }}>
                      <Avatar name={m.display_name} color={m.color} photoPath={m.photo_path} size={28} />
                      <Text variant="caption" style={{ fontWeight: '600' }}>
                        {m.display_name}
                        {m.id === me?.id ? ` (${t('common.you')})` : ''}
                      </Text>
                    </Row>
                  ))}
                </Row>
                {inviteRow}
              </>)}
              {formError ? <Text color={c.danger}>{formError}</Text> : null}
            </>
          ) : (
            <>
              {me ? (
                // Your photo, centred: a tap opens Change / Remove under it
                <View style={{ alignItems: 'center' }}>
                  <DropdownButton label={t('settings.photoMenu')} minWidth={200} items={photoMenu} style={{ opacity: photoBusy ? 0.5 : 1 }}>
                    {() => (
                      <View>
                        <Avatar name={me.display_name} color={me.color} photoPath={me.photo_path} size={96} />
                        <View style={{ position: 'absolute', bottom: 0, [lang === 'he' ? 'left' : 'right']: 0, width: 30, height: 30, borderRadius: 15, backgroundColor: c.primary, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: c.card }}>
                          <Ionicons name="camera" size={15} color={c.primaryText} />
                        </View>
                      </View>
                    )}
                  </DropdownButton>
                </View>
              ) : null}
              <Field value={text} onChangeText={setText} autoFocus maxLength={40} />
            </>
          )}
          {edit === 'me' ? (
            // With a photo the colour isn't seen on the avatar: greyed out, with why
            <View style={{ gap: space.sm }}>
            <Row style={{ justifyContent: 'center', opacity: me?.photo_path ? 0.35 : 1 }} gap={space.md}>
              {MEMBER_COLORS.map((col) => (
                <Pressable
                  key={col}
                  accessibilityRole="radio"
                  accessibilityLabel={t('settings.myColor')}
                  accessibilityState={{ checked: me?.color === col, disabled: !!me?.photo_path }}
                  disabled={!!me?.photo_path}
                  style={hitArea(34)}
                  onPress={() => me && !me.photo_path && !blockedInDemo(queryClient) && changes.updateMyMember(me.id, { color: col })}
                >
                  <View
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 17,
                      backgroundColor: col,
                      borderWidth: 3,
                      borderColor: me?.color === col ? c.text : 'transparent',
                    }}
                  />
                </Pressable>
              ))}
            </Row>
            {me?.photo_path ? (
              <Text variant="caption" muted center>
                {t('settings.colorWithPhoto')}
              </Text>
            ) : null}
            </View>
          ) : null}
          {/* Participants has nothing to save (invites and removals act at once) */}
          {edit === 'trip' && group === 'participants' ? null : (
          <Button
            title={t('common.save')}
            disabled={!text.trim()}
            onPress={() => {
              if (blockedInDemo(queryClient)) return setEdit(null);
              if (edit === 'trip') {
                const s = hasDates ? isoDate(start) : null;
                const e = hasDates ? isoDate(end) : null;
                if (s && e && e < s) return setFormError(t('settings.datesInvalid'));
                const budget = budgetText.trim() ? parseAmount(budgetText, HOME_CURRENCY) : null;
                if (budgetText.trim() && (budget == null || budget <= 0)) return setFormError(t('errors.invalid_amount'));
                if (budget !== totalBudget) changes.setBudget('total', budget);
                // 0 is a real fee (0%), empty is unset
                const fee = feeFromInput(feeText);
                if (fee != null && Number.isNaN(fee)) return setFormError(t('errors.invalid_fee'));
                changes.updateTrip({
                  name: text.trim(),
                  start_date: s,
                  end_date: e,
                  default_currency: currency,
                  theme_color: themeColor === 'blue' ? null : themeColor,
                  countries,
                });
                // The card fee is each person's own (their card), saved on their member row
                const myFee = memberFeePct(me, trip);
                if (me && (myFee == null ? null : Number(myFee)) !== fee) changes.updateMyMember(me.id, { card_fx_fee_pct: fee });
              }
              else if (me) changes.updateMyMember(me.id, { display_name: text.trim() });
              setEdit(null);
            }}
          />
          )}
        </View>
      </Sheet>
      <CurrencyPicker visible={pickCurrency} value={currency} onSelect={setCurrency} onClose={() => setPickCurrency(false)} />
      <CountryPicker
        visible={pickCountries}
        multi
        title={t('taxFree.countries')}
        selected={countries}
        onPick={(code) => setCountries((list) => (list.includes(code) ? list.filter((x) => x !== code) : list.length >= 10 ? list : [...list, code]))}
        onClose={() => setPickCountries(false)}
      />
      <ImageCropper
        uri={cropUri}
        shape="circle"
        outputSize={512}
        fit="cover"
        onCancel={() => setCropUri(null)}
        onConfirm={async (canvas) => {
          const url = await canvasToJpegUrl(canvas);
          setCropUri(null);
          try {
            await saveMemberPhoto(url);
          } finally {
            URL.revokeObjectURL(url);
          }
        }}
      />
    </Screen>
  );
}

type TripGroup = 'general' | 'destinations' | 'budget' | 'participants';

/**
 * One section of Trip settings: with every section shown, a titled group
 * card; when a row opened just this one, its fields alone (the sheet's title
 * names it). A plain function, not a component, so fields keep their focus.
 */
function tripSection(open: TripGroup | null, key: TripGroup, icon: IconName, title: string, body: ReactNode) {
  if (open === null)
    return (
      <SettingsGroup key={key} icon={icon} title={title}>
        {body}
      </SettingsGroup>
    );
  if (open !== key) return null;
  return (
    <View key={key} style={{ gap: space.md }}>
      {body}
    </View>
  );
}

/** A quiet group title over a card on the main Settings list. */
function SectionHeader({ title }: { title: string }) {
  return (
    <Text variant="caption" muted accessibilityRole="header" style={{ fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', paddingHorizontal: space.sm, marginTop: space.sm, marginBottom: -space.xs }}>
      {title}
    </Text>
  );
}
