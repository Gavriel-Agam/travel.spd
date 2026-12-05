import { Redirect, Stack, usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { takePendingJoin } from '@/lib/inviteLink';
import { View } from 'react-native';
import { SyncBar } from '@/ui/SyncStatus';
import { FeedbackBanner } from '@/ui/Feedback';
import { useActiveTrip, useCurrencyList, useRates, useTripCoverUrl, useTripRealtime } from '@/api/queries';
import { useTripLook } from '@/store/tripLook';
import { useOutboxSync } from '@/hooks/useOutboxSync';
import { useSmartImportSync } from '@/hooks/useSmartImport';
import { useVoiceSync } from '@/hooks/useVoiceExpense';
import { useLiveLocation } from '@/hooks/useExpenseLocation';
import { useCountryBackfill } from '@/hooks/useCountryBackfill';
import { useT } from '@/i18n';
import { dayKey } from '@/lib/stats';
import { ErrorView, OfflineNoData, Screen, ScreenSkeleton } from '@/ui/primitives';
import { useOnline } from '@/hooks/useOutboxSync';
import { errorCode } from '@/lib/supabase';
import { useColors } from '@/theme';

export default function AppLayout() {
  const c = useColors();
  const { lang } = useT();
  const pathname = usePathname();
  const { trip, data: trips, error, fetchStatus, refetch } = useActiveTrip();
  const online = useOnline();
  // An invite link opened before signing in: go to the join form with its code
  const [pendingJoin] = useState(() => takePendingJoin());
  useCurrencyList();
  useTripRealtime(trip?.id);
  useOutboxSync();
  // Smart imports queued offline: read them once the connection is back
  useSmartImportSync();
  // Voice expenses recorded offline: read them once the connection is back
  useVoiceSync();
  // Where the phone is, kept current (app opened or back in front; never prompts by itself)
  useLiveLocation(lang);
  // Older expenses of the trip: the country they were really added in
  useCountryBackfill();
  // Fetch today's rates on launch so conversion keeps working if the connection drops later
  useRates(dayKey(new Date(), trip?.timezone ?? 'UTC'));

  // The trip's accent colour and cover photo, for every screen of the trip
  const cover = useTripCoverUrl(trip?.cover_path);
  const setLook = useTripLook((s) => s.setLook);
  useEffect(() => setLook({ theme: trip?.theme_color ?? null, coverUrl: cover.data ?? null }), [trip?.theme_color, cover.data]);
  useEffect(() => () => setLook({ theme: null, coverUrl: null }), []);

  // The trip list isn't known yet (still loading, restoring the saved copy, or
  // offline with nothing saved). Never treat that as "no trips" (which would
  // send the user to onboarding) and never wait forever.
  if (trips === undefined) {
    if (error && errorCode(error) !== 'network')
      return (
        <Screen contentStyle={{ flexGrow: 1, justifyContent: 'center' }}>
          <ErrorView error={error} onRetry={refetch} />
        </Screen>
      );
    if (!online || fetchStatus === 'paused' || error) return <OfflineNoData onRetry={refetch} />;
    return <ScreenSkeleton />;
  }

  const hasTrip = !!trip;
  if (pendingJoin && !pathname.startsWith('/onboarding/join'))
    return <Redirect href={{ pathname: '/onboarding/join', params: { code: pendingJoin } }} />;
  // Without a trip, start at the choice screen (create or join). Otherwise the
  // router falls back to whichever onboarding screen it finds first.
  if (!hasTrip && !pathname.startsWith('/onboarding') && !pathname.startsWith('/join/')) return <Redirect href="/onboarding" />;
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }}>
      <Stack.Protected guard={hasTrip}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="expense/new" options={{ presentation: 'modal' }} />
        <Stack.Screen name="expense/[id]/index" />
        <Stack.Screen name="expense/[id]/edit" options={{ presentation: 'modal' }} />
        <Stack.Screen name="categories" />
        <Stack.Screen name="payments" />
        <Stack.Screen name="settle" />
        <Stack.Screen name="deleted" />
        <Stack.Screen name="ingestion" />
        <Stack.Screen name="statement" />
        <Stack.Screen name="checklist" />
        <Stack.Screen name="settings/[section]" />
        <Stack.Screen name="smart-import/[id]" />
      </Stack.Protected>
      <Stack.Screen name="onboarding/index" />
      <Stack.Screen name="onboarding/create" />
      <Stack.Screen name="onboarding/join" />
      <Stack.Screen name="join/[code]" />
    </Stack>
      {/* Offline / syncing / all synced: a pill floating over the top, outside the page's flow (nothing shifts) */}
      {trip ? <SyncBar tripId={trip.id} /> : null}
      {/* Feedback panel (⋮ › Contact us, or by itself once after signing up): floats over the page */}
      {trip ? <FeedbackBanner tripId={trip.id} /> : null}
    </View>
  );
}
