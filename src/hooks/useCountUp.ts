import { useEffect, useRef, useState } from 'react';
import { countUpAt } from '@/lib/countUp';
import { useReducedMotion } from './useReducedMotion';

/**
 * A total that counts up (1 s, ease-out) when it grows while the screen is
 * open. The first value, a drop, and a change of `scope` (another trip or
 * view) show at once. A rise during a count continues from the number on
 * screen. Reduce motion: always at once.
 */
export function useCountUp(target: number, scope: string): number {
  const still = useReducedMotion();
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  const scopeRef = useRef(scope);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    const stop = () => {
      if (frame.current != null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
    const jump = (v: number) => {
      stop();
      shownRef.current = v;
      setShown(v);
    };
    const sameScope = scopeRef.current === scope;
    scopeRef.current = scope;
    const from = shownRef.current;
    if (!sameScope || still || target <= from) {
      jump(target);
      return;
    }
    stop();
    const start = Date.now();
    const step = () => {
      const raw = countUpAt(from, target, Date.now() - start);
      // A whole amount prints without its ".00" and would narrow the line for a frame
      const v = raw !== target && raw % 100 === 0 && target % 100 !== 0 ? raw + 1 : raw;
      shownRef.current = v;
      setShown(v);
      frame.current = v === target ? null : requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return stop;
  }, [target, scope, still]);

  return shown;
}
