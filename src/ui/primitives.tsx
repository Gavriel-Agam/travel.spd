import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as RNText,
  TextInput,
  View,
  type PressableProps,
  type ScrollViewInstance,
  type ScrollViewProps,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { caretAfterUnits, formatAmountTyping, unitsBefore } from '@/lib/amountInput';
import { flatten, readableOn } from '@/lib/contrast';
import { errorCode } from '@/lib/supabase';
import { useT } from '@/i18n';
import { useTripLook } from '@/store/tripLook';
import { useMemberPhotoUrl } from '@/api/queries';
import { radius, space, useColors } from '@/theme';
import { PULL_TRIGGER, usePullToRefresh, type PullState } from '@/hooks/usePullToRefresh';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useTabBarSpace } from './tabBarSpace';

export type IconName = ComponentProps<typeof Ionicons>['name'];

/**
 * A 44 x 44 touch area around a small icon (WCAG 2.5.5) without moving the
 * layout: the extra room is taken back with a negative margin.
 */
export function hitArea(size: number): ViewStyle {
  const extra = Math.max(0, (44 - size) / 2);
  return { minWidth: 44, minHeight: 44, margin: -extra, alignItems: 'center', justifyContent: 'center' };
}

export function tap() {
  if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
}

// ---------------------------------------------------------------- text

type Variant = 'hero' | 'title' | 'h2' | 'body' | 'label' | 'caption' | 'mono';

const variants: Record<Variant, TextStyle> = {
  hero: { fontSize: 34, fontWeight: '800', letterSpacing: -0.8 },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.5 },
  h2: { fontSize: 17, fontWeight: '700' },
  body: { fontSize: 15, fontWeight: '400' },
  label: { fontSize: 13, fontWeight: '600' },
  caption: { fontSize: 12, fontWeight: '500' },
  mono: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
};

const LETTER = /\p{L}/u;

/** The text of plain string / number children, or null when there is anything else inside. */
function plainText(children: ReactNode): string | null {
  if (children == null || typeof children === 'boolean') return '';
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) {
    let out = '';
    for (const ch of children) {
      const part = plainText(ch);
      if (part == null) return null;
      out += part;
    }
    return out;
  }
  return null;
}

/**
 * Amounts and other text without letters ("700.64 ₪", "12%"). The browser
 * reads them as left-to-right and lines them up on the left even in Hebrew;
 * they should start on the right like the words around them.
 */
function rtlNumbersOnly(children: ReactNode) {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || document.documentElement.dir !== 'rtl') return false;
  const text = plainText(children);
  return text != null && text.trim() !== '' && !LETTER.test(text);
}

export function Text({
  variant = 'body',
  muted,
  faint,
  color,
  center,
  style,
  ...rest
}: TextProps & { variant?: Variant; muted?: boolean; faint?: boolean; color?: string; center?: boolean }) {
  const c = useColors();
  const { lang } = useT();
  return (
    <RNText
      {...rest}
      style={[
        variants[variant],
        { color: color ?? (faint ? c.textFaint : muted ? c.textMuted : c.text), writingDirection: 'auto' },
        // Start-aligned by the interface language, not by the text's own script: an
        // English name in the Hebrew app ("Spa offline", "7-Eleven") still starts at the right
        { textAlign: center ? 'center' : rtlNumbersOnly(rest.children) || lang === 'he' ? 'right' : 'left' },
        style,
      ]}
    />
  );
}

// ---------------------------------------------------------------- layout

/**
 * The trip's cover photo as a faint backdrop behind a screen (only while a trip
 * with a photo is open). Low opacity so text on the page keeps its contrast.
 */
export function TripBackdrop() {
  const uri = useTripLook((s) => s.coverUrl);
  if (!uri) return null;
  return (
    <Image
      source={{ uri }}
      resizeMode="cover"
      accessibilityIgnoresInvertColors
      style={[StyleSheet.absoluteFill, { opacity: 0.07 }]}
      pointerEvents="none"
    />
  );
}

export function Screen({
  children,
  scroll = true,
  edges = ['top'],
  contentStyle,
  onRefresh,
  refreshEnabled = true,
  ...rest
}: {
  children: ReactNode;
  scroll?: boolean;
  edges?: Edge[];
  contentStyle?: StyleProp<ViewStyle>;
  ref?: Ref<ScrollViewInstance>;
  /** Pull down at the top to run it: a spinner header until it finishes, then a green ✓. */
  onRefresh?: () => Promise<unknown>;
  /** False while something on the screen is being dragged. */
  refreshEnabled?: boolean;
} & ScrollViewProps) {
  const c = useColors();
  const y = useRef(0);
  const pull = usePullToRefresh(onRefresh ?? noRefresh, { getY: () => y.current, enabled: !!onRefresh && refreshEnabled });
  // On a tab: room for the floating tab bar under the last card
  const tabBarSpace = useTabBarSpace();
  const touch = onRefresh ? pull.touchProps : {};
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: c.bg }}>
      <TripBackdrop />
      {onRefresh ? <PullHeader pull={pull.pull} phase={pull.phase} /> : null}
      {scroll ? (
        <ScrollView
          contentContainerStyle={[{ padding: space.lg, paddingBottom: 120 + tabBarSpace, gap: space.lg }, contentStyle]}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          {...rest}
          {...touch}
          style={[onRefresh && Platform.OS === 'web' ? ({ overscrollBehaviorY: 'contain' } as object) : null, rest.style]}
          onScroll={(e) => {
            y.current = e.nativeEvent.contentOffset.y;
            rest.onScroll?.(e);
          }}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[{ flex: 1 }, contentStyle]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const noRefresh = async () => {};

export function Row({ children, gap = space.sm, style, align = 'center' }: {
  children: ReactNode;
  gap?: number;
  style?: StyleProp<ViewStyle>;
  align?: ViewStyle['alignItems'];
}) {
  return <View style={[{ flexDirection: 'row', alignItems: align, gap }, style]}>{children}</View>;
}

export function Card({ children, style, onPress }: { children: ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void }) {
  const c = useColors();
  const base: ViewStyle = {
    backgroundColor: c.card,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.md,
    shadowColor: '#11142D',
    shadowOpacity: 0.05,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 1,
  };
  if (!onPress) return <View style={[base, style]}>{children}</View>;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [base, pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] }, style]}>
      {children}
    </Pressable>
  );
}

export function SectionHeader({ title, action, onAction, end }: { title: string; action?: string; onAction?: () => void; end?: ReactNode }) {
  const c = useColors();
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <Text variant="h2" style={{ flexShrink: 1 }} numberOfLines={1}>
        {title}
      </Text>
      {end ?? null}
      {action ? (
        <Pressable onPress={onAction} hitSlop={10}>
          <Text variant="label" color={c.primary}>
            {action}
          </Text>
        </Pressable>
      ) : null}
    </Row>
  );
}

export function Divider() {
  const c = useColors();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />;
}

// ---------------------------------------------------------------- controls

export function Button({
  title,
  onPress,
  variant = 'primary',
  loading,
  disabled,
  icon,
  style,
}: {
  title: string;
  onPress?: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
  style?: StyleProp<ViewStyle>;
}) {
  const c = useColors();
  const bg = { primary: c.primary, secondary: c.primarySoft, ghost: 'transparent', danger: c.dangerSoft }[variant];
  const fg = { primary: c.primaryText, secondary: c.primary, ghost: c.primary, danger: c.danger }[variant];
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      onPress={() => {
        tap();
        onPress?.();
      }}
      style={({ pressed }) => [
        {
          height: 52,
          borderRadius: radius.md,
          backgroundColor: bg,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: space.sm,
          paddingHorizontal: space.lg,
          opacity: off ? 0.5 : pressed ? 0.85 : 1,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
          <Text variant="h2" color={fg} style={{ fontSize: 16 }}>
            {title}
          </Text>
        </>
      )}
    </Pressable>
  );
}

export function IconButton({ name, onPress, size = 22, color, label }: {
  name: IconName;
  onPress?: () => void;
  size?: number;
  color?: string;
  label?: string;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: pressed ? c.cardAlt : 'transparent',
      })}
    >
      <Ionicons name={name} size={size} color={color ?? c.text} />
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, onLongPress, icon, color, size = 'md' }: {
  label: string;
  /** "lg": a bigger touch target (44 pt high) for the main choices of a form. */
  size?: 'md' | 'lg';
  selected?: boolean;
  onPress?: () => void;
  /** Also stops a long hold from counting as a tap (chips that can be dragged). */
  onLongPress?: () => void;
  /** An emoji, or a ready element (e.g. a category's picture). */
  icon?: string | ReactNode;
  color?: string;
}) {
  const c = useColors();
  const accent = color ?? c.primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      onPress={() => {
        tap();
        onPress?.();
      }}
      onLongPress={onLongPress}
      // The touch area is always 44 high; a regular chip looks 36 high inside it
      style={({ pressed }) => ({ height: 44, justifyContent: 'center', marginVertical: size === 'lg' ? 0 : -4, opacity: pressed ? 0.8 : 1 })}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          // Taller, not wider: the payment line still fits card, cash and Bit on a phone
          paddingHorizontal: 14,
          height: size === 'lg' ? 44 : 36,
          borderRadius: radius.pill,
          // A tint of the colour with an outline: some category colours can't carry readable text
          backgroundColor: selected ? flatten(accent + '2E', c.card) : c.cardAlt,
          borderWidth: 1.5,
          borderColor: selected ? accent : 'transparent',
        }}
      >
        {typeof icon === 'string' ? <RNText style={{ fontSize: size === 'lg' ? 17 : 15 }}>{icon}</RNText> : icon ?? null}
        <Text variant="label" color={c.text} style={selected ? { fontWeight: '700' } : undefined}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * On/off switch. Replaces React Native's Switch, whose web version draws the
 * knob outside the track in right-to-left layouts (Hebrew). The knob sits at
 * the start when off and the end when on, so it mirrors with the language.
 */
export function Toggle({ value, onValueChange, label, disabled }: {
  value: boolean;
  onValueChange: (v: boolean) => void;
  /** Screen reader name, when no visible text labels the toggle. */
  label?: string;
  disabled?: boolean;
}) {
  const c = useColors();
  return (
    <Pressable
      role="switch"
      aria-checked={value}
      aria-disabled={disabled}
      aria-label={label}
      disabled={disabled}
      onPress={() => {
        tap();
        onValueChange(!value);
      }}
      // 44 high to touch; the switch itself is drawn 28 high in the middle
      style={{ height: 44, minWidth: 50, justifyContent: 'center', alignItems: 'center', marginVertical: -8, opacity: disabled ? 0.5 : 1 }}
    >
      <View
        style={{
          width: 46,
          height: 28,
          borderRadius: 14,
          padding: 3,
          justifyContent: 'center',
          alignItems: value ? 'flex-end' : 'flex-start',
          backgroundColor: value ? c.primary : c.track,
        }}
      >
        <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF', boxShadow: '0 1px 3px rgba(0,0,0,0.3)' }} />
      </View>
    </Pressable>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const c = useColors();
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', backgroundColor: c.cardAlt, borderRadius: radius.md, padding: 3 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            onPress={() => {
              tap();
              onChange(o.value);
            }}
            style={{
              flex: 1,
              minHeight: 38,
              paddingVertical: 9,
              borderRadius: radius.sm,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: on ? c.card : 'transparent',
              shadowColor: '#000',
              shadowOpacity: on ? 0.08 : 0,
              shadowRadius: 4,
              shadowOffset: { width: 0, height: 1 },
            }}
          >
            <Text variant="label" color={on ? c.text : c.textMuted} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Text fields follow the language, also while empty: in Hebrew the placeholder
 * and the text sit on the right, in English on the left. (A browser field
 * decides its direction from what is typed, so an empty one, showing its
 * placeholder, used to fall back to the left.) Once something is typed the
 * browser lays it out by its own letters, so an English word or an email in a
 * Hebrew screen still reads left to right.
 */
export function useTextFieldDirection(value: string | undefined) {
  const { lang } = useT();
  const rtl = lang === 'he';
  return {
    rtl,
    align: { textAlign: rtl ? 'right' : 'left' } as TextStyle,
    ...(Platform.OS === 'web' ? { dir: value ? 'auto' : rtl ? 'rtl' : 'ltr' } : null),
  };
}

/**
 * Money fields: 1,234.5 as you type (digits, one decimal point, the currency's
 * decimals). In the browser the caret stays after the same digit when a
 * separator appears or moves.
 */
export function useAmountTyping(decimals: number, onChange: ((text: string) => void) | undefined, ref?: Ref<TextInputInstance>) {
  const own = useRef<TextInputInstance>(null);
  const caret = useRef<number | null>(null);
  const node = () => own.current as unknown as { selectionStart?: number | null; setSelectionRange?: (a: number, b: number) => void } | null;
  useLayoutEffect(() => {
    if (caret.current == null) return;
    node()?.setSelectionRange?.(caret.current, caret.current);
    caret.current = null;
  });
  return {
    ref: (v: TextInputInstance | null) => {
      own.current = v;
      if (typeof ref === 'function') ref(v);
      else if (ref) (ref as { current: TextInputInstance | null }).current = v;
    },
    onChangeText: (raw: string) => {
      const next = formatAmountTyping(raw, decimals);
      const at = Platform.OS === 'web' ? node()?.selectionStart : null;
      if (typeof at === 'number') caret.current = caretAfterUnits(next, unitsBefore(raw, at));
      onChange?.(next);
    },
  };
}

/** The round ✕ inside a field that empties it. Sits where the text ends (left in Hebrew, right in English). */
export function ClearButton({ onPress, rtl, inset = space.sm }: { onPress: () => void; rtl: boolean; inset?: number }) {
  const c = useColors();
  const { t } = useT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('common.clearText')}
      hitSlop={6}
      onPress={() => {
        tap();
        onPress();
      }}
      style={{ position: 'absolute', top: 0, bottom: 0, width: 32, alignItems: 'center', justifyContent: 'center', ...(rtl ? { left: inset } : { right: inset }) }}
    >
      <Ionicons name="close-circle" size={18} color={c.textFaint} />
    </Pressable>
  );
}

/**
 * An editable control that stands out from the surface it sits on: the card
 * colour, a clear border, and the accent colour as a ring while focused.
 */
export function inputSurface(c: { card: string; textFaint: string; primary: string; danger: string }, focused = false, error = false) {
  return {
    backgroundColor: c.card,
    borderWidth: 1.5,
    borderColor: error ? c.danger : focused ? c.primary : c.textFaint + '66',
  } as const;
}

export function Field({
  label,
  error,
  hint,
  style,
  amountDecimals,
  clearable = true,
  inputRef,
  outlined,
  ...input
}: TextInputProps & {
  /** A white (dark: card) field with a visible border and a focus ring, for forms on a tinted surface. */
  outlined?: boolean;
  label?: string;
  error?: string | null;
  hint?: string;
  /** A money field: shown as 1,234.5 while typing, with this many decimals at most. */
  amountDecimals?: number;
  /** A ✕ that empties the field while it has text (single-line fields). */
  clearable?: boolean;
  inputRef?: Ref<TextInputInstance>;
}) {
  const c = useColors();
  const value = typeof input.value === 'string' ? input.value : undefined;
  const direction = useTextFieldDirection(value);
  const amount = useAmountTyping(amountDecimals ?? 0, input.onChangeText, inputRef);
  const showClear = clearable && !input.multiline && input.editable !== false && !!value && !!input.onChangeText;
  const [focused, setFocused] = useState(false);
  // Room for the ✕ at the end of the text; centred text keeps its centre (room on both sides)
  const centred = StyleSheet.flatten(style)?.textAlign === 'center';
  const clearRoom = centred ? { paddingHorizontal: 44 } : { [direction.rtl ? 'paddingLeft' : 'paddingRight']: 44 };
  return (
    <View style={{ gap: 6 }}>
      {label ? (
        <Text variant="label" muted>
          {label}
        </Text>
      ) : null}
      <View style={{ position: 'relative' }}>
        <TextInput
          placeholderTextColor={c.textFaint}
          {...input}
          {...(Platform.OS === 'web' ? ({ dir: direction.dir } as object) : null)}
          ref={amountDecimals != null ? amount.ref : inputRef}
          onChangeText={amountDecimals != null ? amount.onChangeText : input.onChangeText}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[
            {
              minHeight: 50,
              borderRadius: radius.md,
              backgroundColor: c.cardAlt,
              paddingHorizontal: space.lg,
              paddingVertical: 12,
              fontSize: 16,
              color: c.text,
              borderWidth: 1,
              borderColor: error ? c.danger : 'transparent',
            } as TextStyle,
            outlined ? inputSurface(c, focused, !!error) : null,
            direction.align,
            showClear ? clearRoom : null,
            style,
          ]}
        />
        {showClear ? <ClearButton rtl={direction.rtl} onPress={() => input.onChangeText?.('')} /> : null}
      </View>
      {error ? (
        <Text variant="caption" color={c.danger}>
          {error}
        </Text>
      ) : hint ? (
        <Text variant="caption" muted>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

export function ListRow({ icon, iconBg, title, subtitle, right, onPress, onLongPress, chevron }: {
  icon?: ReactNode;
  iconBg?: string;
  title: string;
  subtitle?: string;
  right?: ReactNode;
  onPress?: PressableProps['onPress'];
  /** Also keeps a long hold (picking the row up to drag it) from counting as a tap. */
  onLongPress?: PressableProps['onLongPress'];
  chevron?: boolean;
}) {
  const c = useColors();
  const { lang } = useT();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : undefined}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <Row gap={space.md} style={{ paddingVertical: 10 }}>
        {icon ? (
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              backgroundColor: iconBg ?? c.cardAlt,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {icon}
          </View>
        ) : null}
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="body" style={{ fontWeight: '600' }} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text variant="caption" muted numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {right}
        {chevron ? <Ionicons name={lang === 'he' ? 'chevron-back' : 'chevron-forward'} size={18} color={c.textFaint} /> : null}
      </Row>
    </Pressable>
  );
}

// ---------------------------------------------------------------- feedback

export function ProgressBar({ value, color, height = 8, track }: { value: number; color?: string; height?: number; track?: string }) {
  const c = useColors();
  const pct = Math.max(0, Math.min(100, value));
  return (
    <View style={{ height, borderRadius: height, backgroundColor: track ?? c.track, overflow: 'hidden' }}>
      <View style={{ width: `${pct}%`, height: '100%', borderRadius: height, backgroundColor: color ?? c.primary }} />
    </View>
  );
}

/**
 * Full-screen placeholder while a tab's data loads: the rough shape of a
 * screen (title, big card, two small cards, rows) gently pulsing, in the app's
 * own colours, so switching tabs never flashes white or empty.
 */
export function ScreenSkeleton({ rowsOnly = false }: { rowsOnly?: boolean }) {
  const c = useColors();
  const pulse = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver: Platform.OS !== 'web' }),
        Animated.timing(pulse, { toValue: 0.55, duration: 650, useNativeDriver: Platform.OS !== 'web' }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, []);
  const block = (style: ViewStyle) => <View style={[{ backgroundColor: c.cardAlt, borderRadius: radius.lg }, style]} />;
  const rows = (
    <View style={{ backgroundColor: c.card, borderRadius: radius.lg, padding: space.lg, gap: space.lg }}>
      {[0, 1, 2, 3, 4].map((i) => (
        <Row key={i} gap={space.md}>
          {block({ width: 40, height: 40, borderRadius: 12 })}
          <View style={{ flex: 1, gap: 6 }}>
            {block({ width: '60%', height: 12, borderRadius: 6 })}
            {block({ width: '35%', height: 10, borderRadius: 5 })}
          </View>
          {block({ width: 64, height: 14, borderRadius: 7 })}
        </Row>
      ))}
    </View>
  );
  // Inside a screen that already shows its own header (Expenses list)
  if (rowsOnly)
    return (
      <Animated.View style={{ flex: 1, paddingHorizontal: space.lg, paddingTop: space.sm, opacity: pulse }} accessibilityLabel="Loading">
        {rows}
      </Animated.View>
    );
  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: c.bg }} accessibilityLabel="Loading" accessibilityRole="progressbar">
      <Animated.View style={{ flex: 1, padding: space.lg, gap: space.lg, opacity: pulse }}>
        <View style={{ gap: 8 }}>
          {block({ width: 70, height: 12, borderRadius: 6 })}
          {block({ width: '55%', height: 28, borderRadius: 10 })}
        </View>
        {block({ height: 150, borderRadius: radius.xl })}
        <Row gap={space.md}>
          {block({ flex: 1, height: 90 })}
          {block({ flex: 1, height: 90 })}
        </Row>
        {rows}
      </Animated.View>
    </SafeAreaView>
  );
}

export function Loading({ label }: { label?: string }) {
  const c = useColors();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl, gap: space.md }}>
      <ActivityIndicator color={c.primary} />
      {label ? <Text muted>{label}</Text> : null}
    </View>
  );
}

export function EmptyState({ emoji, title, body, action, onAction }: {
  emoji: string;
  title: string;
  body?: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <View style={{ alignItems: 'center', padding: space.xl, gap: space.sm }}>
      <RNText style={{ fontSize: 44 }}>{emoji}</RNText>
      <Text variant="h2" center>
        {title}
      </Text>
      {body ? (
        <Text muted center>
          {body}
        </Text>
      ) : null}
      {action ? <Button title={action} onPress={onAction} variant="secondary" style={{ marginTop: space.sm }} /> : null}
    </View>
  );
}

/**
 * Offline, and this screen's data was never saved on the device (e.g. a trip
 * opened for the first time on a plane). Never a spinner that waits forever:
 * it says so, and fills in by itself once the connection is back.
 */
export function OfflineNoData({ onRetry }: { onRetry?: () => void }) {
  const { t } = useT();
  return (
    <Screen contentStyle={{ flexGrow: 1, justifyContent: 'center' }}>
      <EmptyState emoji="📡" title={t('sync.noSavedTitle')} body={t('sync.noSavedBody')} action={onRetry ? t('common.retry') : undefined} onAction={onRetry} />
    </Screen>
  );
}

export function ErrorView({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useT();
  const code = errorCode(error);
  const detail = (error as { message?: string })?.message ?? String(error);
  return (
    <View style={{ gap: space.sm }}>
      <EmptyState
        emoji="⚠️"
        title={t('errors.title')}
        body={t(`errors.${code}`)}
        action={onRetry ? t('common.retry') : undefined}
        onAction={onRetry}
      />
      {/* The technical reason, so a screenshot is enough to diagnose (also logged to the server) */}
      {code === 'unknown' ? (
        <Text variant="caption" faint center selectable>
          {t('errors.reference', { detail: detail.slice(0, 160) })}
        </Text>
      ) : null}
    </View>
  );
}

export function Banner({ text, color, icon = 'alert-circle', onPress, onClose, closeLabel }: { text: string; color: string; icon?: IconName; onPress?: () => void; onClose?: () => void; closeLabel?: string }) {
  const c = useColors();
  // The colour marks the icon; the words stay in the main text colour so they read on any tint
  const body = (
    <Row
      style={{
        backgroundColor: color + '1A',
        borderRadius: radius.md,
        padding: space.md,
        paddingEnd: onClose ? space.sm : space.md,
        gap: space.sm,
      }}
    >
      <Ionicons name={icon} size={18} color={color} />
      <Text variant="label" color={c.text} style={{ flex: 1 }}>
        {text}
      </Text>
      {onPress ? <Ionicons name="refresh" size={18} color={color} /> : null}
      {/* × at the end (the left edge in Hebrew) */}
      {onClose ? (
        <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} hitSlop={10} onPress={onClose} style={({ pressed }) => ({ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
          <Ionicons name="close" size={18} color={c.textMuted} />
        </Pressable>
      ) : null}
    </Row>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
      {body}
    </Pressable>
  );
}

export function Dot({ color, size = 10 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

/** A member's circle: their photo if they set one, otherwise their initial on their colour. */
export function Avatar({ name, color, size = 32, photoPath }: { name: string; color: string; size?: number; photoPath?: string | null }) {
  const photo = useMemberPhotoUrl(photoPath);
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      {photo.data ? (
        <Image source={{ uri: photo.data }} style={{ width: size, height: size }} accessibilityIgnoresInvertColors />
      ) : (
        <Text variant="label" color={readableOn(color)} style={{ fontSize: size * 0.42 }}>
          {name.trim().charAt(0).toUpperCase() || '?'}
        </Text>
      )}
    </View>
  );
}

// ---------------------------------------------------------------- pull to refresh

/** Height of the open header while refreshing. */
export const PULL_HEADER_H = 56;

/**
 * The space above a screen's content while pulling to refresh: it opens with
 * the finger and pushes the content down, holds a spinner until the refresh
 * has finished, turns into a green ✓ for a moment (or a short note when
 * offline or it failed) and closes again.
 */
export function PullHeader({ pull, phase }: PullState) {
  const c = useColors();
  const { t } = useT();
  const still = useReducedMotion();
  const h = useRef(new Animated.Value(0)).current;
  const check = useRef(new Animated.Value(0)).current;
  const [shown, setShown] = useState(false);

  const target = phase === 'pulling' ? pull : phase === 'idle' ? 0 : PULL_HEADER_H;
  useEffect(() => {
    if (target > 0) setShown(true);
    // Follows the finger exactly; everything else eases
    if (phase === 'pulling') return h.setValue(pull);
    Animated.timing(h, { toValue: target, duration: still ? 0 : target ? 180 : 240, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start(({ finished }) => {
      if (finished && target === 0) setShown(false);
    });
  }, [target, phase]);

  useEffect(() => {
    if (phase !== 'done') return check.setValue(0);
    if (still) return check.setValue(1);
    Animated.spring(check, { toValue: 1, friction: 5, tension: 160, useNativeDriver: false }).start();
  }, [phase]);

  if (!shown && target === 0) return null;
  const ready = pull >= PULL_TRIGGER;
  return (
    <Animated.View style={{ height: h, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
      {phase === 'refreshing' ? (
        <ActivityIndicator color={c.primary} accessibilityLabel={t('pull.refreshing')} />
      ) : phase === 'done' ? (
        <Animated.View
          accessibilityLabel={t('pull.done')}
          accessibilityLiveRegion="polite"
          style={{ opacity: check, transform: [{ scale: check.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) }] }}
        >
          <View style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: c.success, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="checkmark" size={20} color="#fff" />
          </View>
        </Animated.View>
      ) : phase === 'offline' || phase === 'error' ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Ionicons name={phase === 'offline' ? 'cloud-offline-outline' : 'alert-circle-outline'} size={16} color={phase === 'offline' ? c.textMuted : c.danger} />
          <Text variant="caption" color={phase === 'offline' ? c.textMuted : c.danger} style={{ fontWeight: '600' }}>
            {t(phase === 'offline' ? 'pull.offline' : 'pull.failed')}
          </Text>
        </View>
      ) : (
        // Pulling: the wheel turns with the finger and lights up once letting go will refresh
        <View
          accessibilityLabel={t(ready ? 'pull.release' : 'pull.pull')}
          style={{ opacity: Math.min(1, pull / PULL_TRIGGER), transform: [{ rotate: `${Math.round((pull / PULL_TRIGGER) * 270)}deg` }] }}
        >
          <Ionicons name="refresh" size={22} color={ready ? c.primary : c.textMuted} />
        </View>
      )}
    </Animated.View>
  );
}
