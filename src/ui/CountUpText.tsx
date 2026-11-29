import type { ComponentProps } from 'react';
import { useCountUp } from '@/hooks/useCountUp';
import { Text } from './primitives';

/**
 * A money total that counts up to its new value when it grows (see
 * `useCountUp`). Digits keep one width so the line doesn't shift while counting.
 */
export function CountUpText({
  value,
  scope,
  format,
  style,
  ...rest
}: Omit<ComponentProps<typeof Text>, 'children'> & { value: number; scope: string; format: (v: number) => string }) {
  const shown = useCountUp(value, scope);
  return (
    <Text {...rest} style={[{ fontVariant: ['tabular-nums'] }, style]}>
      {format(shown)}
    </Text>
  );
}
