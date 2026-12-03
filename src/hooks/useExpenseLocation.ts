import { onlineManager } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { BACKGROUND_TIMEOUT_MS, currentPosition, FRESH_MS, placeKey, reversePlace, type Place } from '@/lib/location';
import { usePrefs } from '@/store/prefs';


/**
 * Where the phone is now, for a new expense: the position (asks for permission
 * the first time only; a place from the last 10 minutes, kept on this device
 * across restarts, is reused with no request at all), and a short name and
 * country from this device's cache or, online, from OpenStreetMap. Null when
 * turned off in Settings, denied, or unknown. `quiet`: never shows the
 * permission prompt (app opened or back in front).
 */
export async function capturePlace(lang: string, opts: { quiet?: boolean } = {}): Promise<Place | null> {
  const prefs = usePrefs.getState();
  if (!prefs.saveLocation) return null;
  // Placed in the last 10 minutes (kept across app restarts): reuse it, no new request
  const recent = prefs.lastPlace;
  if (recent && Date.now() - recent.at <= FRESH_MS) return { lat: recent.lat, lng: recent.lng, name: recent.name, country: recent.country ?? null };
  const pos = await currentPosition(opts.quiet ? BACKGROUND_TIMEOUT_MS : undefined, { onlyIfAllowed: opts.quiet });
  if (!pos) {
    const last = usePrefs.getState().lastPlace;
    return last && Date.now() - last.at <= FRESH_MS ? { lat: last.lat, lng: last.lng, name: last.name, country: last.country ?? null } : null;
  }
  const key = placeKey(pos.lat, pos.lng);
  const state = usePrefs.getState();
  let name = state.places[key] ?? null;
  let country = state.placeCountries[key] ?? null;
  if ((!name || !country) && onlineManager.isOnline()) {
    const found = await reversePlace(pos.lat, pos.lng, lang);
    name = name ?? found?.name ?? null;
    country = country ?? found?.country ?? null;
  }
  usePrefs.getState().notePlace(pos.lat, pos.lng, name, country);
  return { ...pos, name, country };
}

/**
 * Keeps "where am I" current while the app is used: when it opens and each
 * time it comes back to the front, a quiet refresh (only once location was
 * allowed, so it never prompts by itself; the phone answers from what it
 * knows). A new expense then starts in the country the person is in now.
 */
export function useLiveLocation(lang: string) {
  const on = usePrefs((s) => s.saveLocation);
  useEffect(() => {
    if (!on || typeof document === 'undefined') return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void capturePlace(lang, { quiet: true });
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [on, lang]);
}

/**
 * The place for a new expense, found while the form is open (never waited
 * for). `locating` while the phone is still looking; `clear` drops it from
 * this expense.
 */
export function useExpenseLocation(active: boolean, lang: string): { place: Place | null; locating: boolean; clear: () => void } {
  const [place, setPlace] = useState<Place | null>(null);
  const [locating, setLocating] = useState(false);
  const on = usePrefs((s) => s.saveLocation);
  useEffect(() => {
    if (!active || !on) {
      setLocating(false);
      return setPlace(null);
    }
    let alive = true;
    setLocating(true);
    capturePlace(lang).then((p) => {
      if (!alive) return;
      setPlace(p);
      setLocating(false);
    });
    return () => {
      alive = false;
    };
  }, [active, on]);
  return { place, locating, clear: () => setPlace(null) };
}

/** The fields sent with a new expense. */
export const placeFields = (p: Place | null | undefined) => (p ? { lat: p.lat, lng: p.lng, location_name: p.name } : {});
