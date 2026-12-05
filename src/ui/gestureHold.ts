import { Platform } from 'react-native';

// A touch that started on something with its own sideways gesture (the stats
// chart and its scrollbar): until the finger or mouse is lifted, the card
// around it must not swipe to Hide or lift to be dragged.
let held = false;
let listening = false;

/** Called when a touch starts inside the chart (or its scrollbar). */
export function holdGestures() {
  held = true;
  if (Platform.OS === 'web' && !listening && typeof window !== 'undefined') {
    listening = true;
    // After the card's own handlers had their look at the end of the touch
    const release = () => setTimeout(releaseGestures, 0);
    for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup'])
      window.addEventListener(type, release, { capture: true });
  }
}

/** The touch ended (native: from the chart's own touch end). */
export function releaseGestures() {
  held = false;
}

/** A touch is held by an inner gesture: the card's swipe and long-press lift stay out. */
export function gesturesHeld() {
  return held;
}
