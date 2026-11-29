import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable } from 'react-native';
import { useT } from '@/i18n';
import { paymentIcon, paymentLabel, type PaymentEntry } from '@/lib/payments';
import { useColors } from '@/theme';
import { ReorderChips } from './ReorderChips';
import { Chip, tap } from './primitives';

// Big enough to tap without hitting the neighbour (Apple's minimum touch target is 44 pt)
const PLUS = 44;

/**
 * Every payment method of the trip, wrapping over as many lines as needed (none
 * hidden), in the trip's order. Hold a chip to drag it to a new place (saved
 * for the trip). The round "+" at the end adds and manages methods.
 */
export function PaymentRow({ keys, entries, selected, onSelect, onReorder, onDragging, onMore }: {
  keys: string[];
  /** The trip's methods with their names and icons (lib/payments `paymentEntries`). */
  entries: readonly PaymentEntry[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  /** Only the trip's offered methods are reordered; others (an older expense's) stay put. */
  onReorder: (keys: string[]) => void;
  onDragging?: (dragging: boolean) => void;
  onMore: () => void;
}) {
  const { t } = useT();
  const c = useColors();
  return (
    <ReorderChips
      items={keys.map((key) => ({
        key,
        node: (
          <Chip
            size="lg"
            icon={paymentIcon(key, entries)}
            label={paymentLabel(key, t, entries)}
            selected={selected === key}
            onPress={() => onSelect(selected === key ? null : key)}
            onLongPress={() => {}}
          />
        ),
      }))}
      onReorder={onReorder}
      onDragging={onDragging}
      trailing={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('payment.manageA11y')}
          onPress={() => {
            tap();
            onMore();
          }}
          hitSlop={6}
          style={({ pressed }) => ({
            width: PLUS,
            height: PLUS,
            borderRadius: PLUS / 2,
            backgroundColor: c.cardAlt,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <Ionicons name="add" size={24} color={c.primary} />
        </Pressable>
      }
    />
  );
}
