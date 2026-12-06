import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Platform, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOnline } from '@/hooks/useOutboxSync';
import { useT } from '@/i18n';
import { applyAppUpdate, useAppUpdateReady } from '@/lib/appUpdate';
import { readableOn } from '@/lib/contrast';
import { useOutbox, useSyncFlash } from '@/store/outbox';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { radius, space, useColors } from '@/theme';
import { Text, type IconName } from './primitives';

const FLASH_MS = 3000;

/**
 * A small pill floating over the top of the screen (under the status bar). It
 * sits above the page, never in its flow, so showing or hiding it never moves
 * anything; it fades and slides in and out, and taps pass through it unless it
 * has an action:
 * - offline: "showing saved data", plus how many changes are waiting;
 * - back online: "syncing…" while queued changes are sent;
 * - then "all synced" for a few seconds;
 * - a change the server refused: asks to open it (✕ closes it until another one fails);
 * - a newer version of the app was downloaded: tap to reload.
 * Nothing at all when everything is normal.
 */
export function SyncBar({ tripId }: { tripId: string }) {
  const { t } = useT();
  const c = useColors();
  const online = useOnline();
  // Select the stored array itself: a selector that builds a new array on
  // every call makes zustand re-render forever (blank screen on Home)
  const all = useOutbox((s) => s.items);
  const items = useMemo(() => all.filter((i) => i.tripId === tripId), [all, tripId]);
  const failedItems = items.filter((i) => i.error);
  const failed = failedItems.length;
  const waiting = items.length - failed;
  // Closed by the user: stays closed until another change fails. Gone by itself
  // once the refused changes are fixed, sent or deleted.
  const failedKey = failedItems.map((i) => `${i.clientId}@${i.queuedAt}`).join('|');
  const [dismissed, setDismissed] = useState('');

  // "All synced" for a moment after a sync or a reconnect
  const flashedAt = useSyncFlash((s) => s.at);
  const updateReady = useAppUpdateReady();
  const [, tick] = useState(0);
  const flashing = flashedAt > 0 && Date.now() - flashedAt < FLASH_MS;
  useEffect(() => {
    if (!flashing) return;
    const id = setTimeout(() => tick((n) => n + 1), FLASH_MS - (Date.now() - flashedAt) + 50);
    return () => clearTimeout(id);
  }, [flashedAt, flashing]);

  let state: PillState | null = null;
  if (failed > 0 && failedKey !== dismissed)
    state = { text: t('sync.failed', { count: failed }), color: c.danger, icon: 'alert-circle', onClose: () => setDismissed(failedKey), closeLabel: t('common.close') };
  else if (!online) state = { text: waiting > 0 ? t('sync.offlineWaiting', { count: waiting }) : t('sync.offline'), color: c.cardAlt, ink: c.textMuted, border: c.border, icon: 'cloud-offline-outline' };
  else if (waiting > 0) state = { text: t('sync.syncing', { count: waiting }), color: c.primary, icon: 'sync' };
  else if (updateReady) state = { text: t('sync.updateReady'), color: c.primary, icon: 'sparkles-outline', onPress: applyAppUpdate };
  else if (flashing) state = { text: t('sync.allSynced'), color: c.success, icon: 'checkmark-circle' };
  return <Pill state={state} />;
}

// Offline is calm grey (working offline is normal), not a warning colour
type PillState = { text: string; color: string; ink?: string; border?: string; icon: IconName; onPress?: () => void; onClose?: () => void; closeLabel?: string };

/** The floating pill: keeps the last state on screen while it fades out. */
function Pill({ state }: { state: PillState | null }) {
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const anim = useRef(new Animated.Value(state ? 1 : 0)).current;
  const [shown, setShown] = useState(state);
  const visible = !!state;
  if (state && (state.text !== shown?.text || state.color !== shown?.color)) setShown(state);

  useEffect(() => {
    Animated.timing(anim, { toValue: visible ? 1 : 0, duration: still ? 0 : visible ? 180 : 240, useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => {
      if (finished && !visible) setShown(null);
    });
  }, [visible, anim, still]);

  if (!shown) return null;
  const ink = shown.ink ?? readableOn(shown.color);
  const pill = (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        maxWidth: '100%',
        backgroundColor: shown.color,
        borderWidth: shown.border ? 1 : 0,
        borderColor: shown.border,
        paddingVertical: 6,
        paddingHorizontal: space.md,
        borderRadius: radius.pill,
        shadowColor: '#000',
        shadowOpacity: shown.border ? 0.08 : 0.18,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 3 },
        elevation: 6,
      }}
    >
      <Ionicons name={shown.icon} size={14} color={ink} />
      <Text variant="caption" color={ink} style={{ flexShrink: 1, fontWeight: '700' }} numberOfLines={1}>
        {shown.text}
      </Text>
      {shown.onPress ? <Ionicons name="refresh" size={14} color={ink} /> : null}
      {shown.onClose ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shown.closeLabel}
          onPress={shown.onClose}
          hitSlop={12}
          style={({ pressed }) => ({ marginStart: 2, opacity: pressed ? 0.6 : 1 })}
        >
          <Ionicons name="close" size={16} color={ink} />
        </Pressable>
      ) : null}
    </View>
  );
  return (
    // Over the page, outside its flow: nothing below it ever moves
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        top: insets.top + 6,
        start: 0,
        end: 0,
        zIndex: 1000,
        alignItems: 'center',
        paddingHorizontal: space.lg,
        opacity: anim,
        transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-12, 0] }) }],
      }}
    >
      {shown.onPress && visible ? (
        <Pressable accessibilityRole="button" onPress={shown.onPress} style={({ pressed }) => ({ maxWidth: '100%', opacity: pressed ? 0.85 : 1 })}>
          {pill}
        </Pressable>
      ) : (
        <View pointerEvents={shown.onClose && visible ? 'box-none' : 'none'} style={{ maxWidth: '100%' }}>
          {pill}
        </View>
      )}
    </Animated.View>
  );
}
