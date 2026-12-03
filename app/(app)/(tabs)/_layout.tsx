import Ionicons from '@expo/vector-icons/Ionicons';
import { primeKeyboard } from '@/lib/keyboardPrimer';
import * as Haptics from 'expo-haptics';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { Platform, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '@/i18n';
import { radius, space, useColorMode, useColors } from '@/theme';
import { TAB_BAR_H, TabBarSpace, tabBarBottom } from '@/ui/tabBarSpace';
import { useExitDemo } from '@/hooks/useExitDemo';
import { readableOn } from '@/lib/contrast';
import { blockedInDemo } from '@/lib/demoPrompt';
import { useIsDemo } from '@/store/prefs';
import { useTabTap } from '@/store/tabTap';
import { Avatar, Text, type IconName } from '@/ui/primitives';
import { useActiveTrip, useMembers } from '@/api/queries';
import { useUserId } from '@/providers/AuthProvider';
import { VoiceCard } from '@/ui/VoiceCard';
import { VoiceBar } from '@/ui/VoiceRecorder';
import { SpeedDial } from '@/ui/SpeedDial';
import { useState } from 'react';

const ICONS: Record<string, [IconName, IconName]> = {
  index: ['home-outline', 'home'],
  expenses: ['receipt-outline', 'receipt'],
  stats: ['pie-chart-outline', 'pie-chart'],
};

/** The "You" tab: your photo in a circle (your initial on your colour without one), ringed when open; same box as the other icons. */
function MeIcon({ focused }: { focused: boolean }) {
  const c = useColors();
  const { trip } = useActiveTrip();
  const userId = useUserId();
  const members = useMembers(trip?.id);
  const me = members.data?.find((m) => m.user_id === userId && !m.removed_at) ?? members.data?.find((m) => m.user_id === userId);
  if (!me) return <Ionicons name={focused ? 'person-circle' : 'person-circle-outline'} size={30} color={focused ? c.primary : c.textMuted} style={{ lineHeight: 30 }} />;
  return (
    // Fills the 30 × 30 tab slot (a circle looks smaller than a line icon of the same box):
    // the photo / initial inside a thin ring, the border colour, or the primary colour when open
    <View style={{ width: 30, height: 30, borderRadius: 15, borderWidth: focused ? 1.5 : 1, borderColor: focused ? c.primary : c.border, alignItems: 'center', justifyContent: 'center' }}>
      <Avatar name={me.display_name} color={me.color} photoPath={me.photo_path} size={focused ? 26 : 28} />
    </View>
  );
}

function TabBar({ state, descriptors, emitter, navigateToTab }: BottomTabBarProps) {
  const c = useColors();
  const { t } = useT();
  const insets = useSafeAreaInsets();
  const demo = useIsDemo();
  const exitDemo = useExitDemo();
  const qc = useQueryClient();
  const onWarning = readableOn(c.warning);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [dial, setDial] = useState(false);
  const mode = useColorMode();
  const web = Platform.OS === 'web';
  return (
    // Floats over the screen's bottom edge (screens leave room for it: TabBarSpace). The voice card,
    // voice bar and + sit just above this box, as before.
    <View pointerEvents="box-none" style={{ position: 'absolute', start: 0, end: 0, bottom: 0 }}>
      {/* Voice: the confirmation card (hidden while the voice bar is open) */}
      <VoiceCard hidden={voiceOpen} />
      {demo ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: c.warning, paddingHorizontal: space.lg, paddingVertical: 8, marginHorizontal: space.lg, marginBottom: 6, borderRadius: radius.lg }}>
          <Ionicons name="eye-outline" size={16} color={onWarning} />
          <Text variant="caption" color={onWarning} style={{ flex: 1, fontWeight: '700' }} numberOfLines={2}>
            {t('demo.banner')}
          </Text>
          <Pressable accessibilityRole="button" onPress={exitDemo} style={{ backgroundColor: onWarning, borderRadius: 999, paddingHorizontal: 14, minHeight: 36, justifyContent: 'center', marginVertical: -4 }}>
            <Text variant="caption" color={c.warning} style={{ fontWeight: '700' }}>
              {t('demo.exit')}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {/* A floating pill, like iOS tab bars: frosted glass on the web, near-opaque on the phone */}
      <View
        accessibilityRole="tablist"
        style={[
          {
            flexDirection: 'row',
            alignItems: 'center',
            height: TAB_BAR_H,
            marginHorizontal: space.md,
            marginBottom: tabBarBottom(insets.bottom),
            paddingHorizontal: 6,
            borderRadius: TAB_BAR_H / 2,
            backgroundColor: c.card + (web ? 'B8' : 'F2'),
            borderWidth: 1,
            borderColor: mode === 'dark' ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.08)',
            shadowColor: '#000',
            shadowOpacity: mode === 'dark' ? 0.45 : 0.14,
            shadowRadius: 20,
            shadowOffset: { width: 0, height: 8 },
            elevation: 10,
          },
          web ? ({ backdropFilter: 'blur(24px) saturate(180%)', WebkitBackdropFilter: 'blur(24px) saturate(180%)' } as object) : null,
        ]}
      >
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const { options } = descriptors[route.key];
          const [off, on] = ICONS[route.name] ?? ['ellipse-outline', 'ellipse'];
          const color = focused ? c.primary : c.textMuted;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              onPress={() => {
                const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                if (event.defaultPrevented) return;
                // Already here: back to the top of this screen
                if (focused) useTabTap.getState().tap(route.name);
                else navigateToTab(route.key);
              }}
              style={[
                { flex: 1, height: TAB_BAR_H - 12, alignItems: 'center', justifyContent: 'center', gap: 2, borderRadius: (TAB_BAR_H - 12) / 2 },
                // The open tab: a soft pill behind its icon and label
                focused ? { backgroundColor: mode === 'dark' ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.06)' } : null,
                web ? ({ touchAction: 'manipulation' } as object) : null,
              ]}
            >
              {/* Every icon in the same 30 × 30 slot, so the labels line up (the icon font is taller than its size on the web) */}
              <View style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                {route.name === 'settings' ? <MeIcon focused={focused} /> : <Ionicons name={focused ? on : off} size={28} color={color} style={{ lineHeight: 28 }} />}
              </View>
              <Text variant="caption" color={color} style={{ fontSize: 12, lineHeight: 15, fontWeight: focused ? '700' : '500' }} numberOfLines={1}>
                {String(options.title ?? route.name)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {/* + opens a small menu (type it or say it) over a dimmed screen */}
      <SpeedDial
        open={dial}
        hidden={voiceOpen}
        onToggle={(open) => {
          if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
          if (open && blockedInDemo(qc)) return;
          setDial(open);
        }}
        onType={() => {
          setDial(false);
          primeKeyboard();
          router.push('/expense/new');
        }}
        onVoice={() => {
          setDial(false);
          setVoiceOpen(true);
        }}
      />
      {voiceOpen ? <VoiceBar onClose={() => setVoiceOpen(false)} /> : null}
    </View>
  );
}

export default function TabsLayout() {
  const { t } = useT();
  const c = useColors();
  const insets = useSafeAreaInsets();
  return (
    <TabBarSpace.Provider value={TAB_BAR_H + tabBarBottom(insets.bottom)}>
    {/* Each tab's container is painted in the app background, so a tab opened for
        the first time never flashes white before it draws */}
    <Tabs screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: c.bg } }} tabBar={(props) => <TabBar {...props} />}>
      <Tabs.Screen name="index" options={{ title: t('tabs.home') }} />
      <Tabs.Screen name="expenses" options={{ title: t('tabs.expenses') }} />
      <Tabs.Screen name="stats" options={{ title: t('tabs.stats') }} />
      <Tabs.Screen name="settings" options={{ title: t('tabs.you') }} />
    </Tabs>
    </TabBarSpace.Provider>
  );
}
