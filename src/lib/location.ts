// Where an expense was added: the phone's position when the expense is
// entered, with a short place name looked up online (OpenStreetMap). Never
// blocks saving: no permission, no fix in time, or offline just means less.

import { notePerm, permState } from './permissions';

export type Place = { lat: number; lng: number; name: string | null; /** ISO code, from the same lookup. */ country?: string | null };

/** Coordinates kept with an expense: ~1 m (5 decimals) is plenty. */
export const roundCoord = (v: number) => Math.round(v * 1e5) / 1e5;
/** Cache key for a place name: ~1 km cell. */
export const placeKey = (lat: number, lng: number) => `${lat.toFixed(2)},${lng.toFixed(2)}`;

export function validCoords(lat: unknown, lng: unknown): boolean {
  return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

export function canLocate(): boolean {
  // The web build (no react-native import here, so the helpers stay testable)
  return typeof document !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.geolocation;
}

/**
 * The 24-hour window (86,400,000 ms): a place and a fix this old are still
 * used, so the phone is never asked for permission again within a day.
 */
export const FRESH_MS = 24 * 60 * 60 * 1000;
/** A request that may show the prompt accepts a fix the phone already has from the last 24 hours. */
export const MAX_AGE_MS = FRESH_MS;
/**
 * Once location is allowed, a place older than this is refreshed quietly (no
 * prompt: the permission is already granted), so moving to another city or
 * country within the 24 hours is still picked up.
 */
export const LIVE_MS = 10 * 60_000;
/** The oldest fix a quiet refresh accepts. */
export const LIVE_MAX_AGE_MS = 5 * 60_000;
/** How long a quiet refresh (app opened or back in front) may take. */
export const BACKGROUND_TIMEOUT_MS = 6000;
/** How long the phone gets to answer; the form never waits for it. */
export const FIX_TIMEOUT_MS = 4000;
let lastFix: { lat: number; lng: number; at: number } | null = null;
// One request at a time: the form and a voice expense opening together share it
let pending: Promise<{ lat: number; lng: number } | null> | null = null;

/**
 * The current position, or null (denied, unavailable, or not within `timeoutMs`).
 * A fix from the last 10 minutes is reused without asking the phone again.
 * Low accuracy and an older fix (24 hours; 5 minutes for a quiet refresh,
 * `live`) are accepted, so the phone answers
 * from what it already knows instead of starting the GPS. Once location was
 * refused, it is not asked again (no repeated prompts); turning "Save
 * location" back on in Settings clears that.
 */
export async function currentPosition(timeoutMs = FIX_TIMEOUT_MS, opts: { onlyIfAllowed?: boolean; live?: boolean } = {}): Promise<{ lat: number; lng: number } | null> {
  if (!canLocate()) return null;
  if (lastFix && Date.now() - lastFix.at <= LIVE_MS) return { lat: lastFix.lat, lng: lastFix.lng };
  if (pending) return pending;
  const perm = await permState('geolocation');
  if (perm === 'denied') return null;
  // A quiet refresh never shows the prompt: only once the person allowed it
  if (opts.onlyIfAllowed && perm !== 'granted') return null;
  if (pending) return pending;
  pending = new Promise<{ lat: number; lng: number } | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(timer);
        notePerm('geolocation', 'granted');
        const fix = { lat: roundCoord(p.coords.latitude), lng: roundCoord(p.coords.longitude) };
        lastFix = { ...fix, at: Date.now() };
        resolve(fix);
      },
      (err) => {
        clearTimeout(timer);
        // Refused: remembered, so the next expense doesn't ask again
        if (err.code === 1) notePerm('geolocation', 'denied');
        resolve(null);
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: opts.live ? LIVE_MAX_AGE_MS : MAX_AGE_MS },
    );
  }).finally(() => {
    pending = null;
  });
  return pending;
}

/** For tests: forget the reused fix. */
export function resetLastFix() {
  lastFix = null;
  pending = null;
}

/** A short name from an OpenStreetMap (Nominatim) reverse lookup: neighbourhood or town, then the city. */
export function placeName(address: Record<string, string> | undefined, fallback?: string): string | null {
  if (!address) return fallback?.split(',').slice(0, 2).join(',').trim() || null;
  const local = address.suburb ?? address.neighbourhood ?? address.quarter ?? address.village ?? address.town ?? null;
  const city = address.city ?? address.town ?? address.municipality ?? address.county ?? address.state ?? null;
  const parts = [local, city].filter((x, i, all): x is string => !!x && all.indexOf(x) === i);
  return parts.length ? parts.join(', ').slice(0, 120) : fallback?.split(',').slice(0, 2).join(',').trim().slice(0, 120) || null;
}

/** The ISO country code in a reverse lookup's address ("th" -> "TH"), or null. */
export function placeCountry(address: Record<string, string> | undefined): string | null {
  const code = address?.country_code?.toUpperCase();
  return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Looks up a short place name and its country (null when offline or it fails). Only the rounded position is sent. */
export async function reversePlace(lat: number, lng: number, lang: string): Promise<{ name: string | null; country: string | null } | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&lat=${lat.toFixed(3)}&lon=${lng.toFixed(3)}&accept-language=${lang === 'he' ? 'he,en' : 'en'}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { address?: Record<string, string>; display_name?: string };
    return { name: placeName(j.address, j.display_name), country: placeCountry(j.address) };
  } catch {
    return null;
  }
}

/** Only the short place name (see reversePlace). */
export async function reverseGeocode(lat: number, lng: number, lang: string): Promise<string | null> {
  return (await reversePlace(lat, lng, lang))?.name ?? null;
}

// ---------------------------------------------------------------- map preview

export const TILE = 256;

/** Web Mercator: the tile (x, y) holding a point at a zoom, and the point's pixel inside that tile. */
export function tileFor(lat: number, lng: number, zoom: number) {
  const n = 2 ** zoom;
  const x = ((lng + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  return { x: Math.floor(x), y: Math.floor(y), px: (x - Math.floor(x)) * TILE, py: (y - Math.floor(y)) * TILE };
}

/** The tiles around a point (3 × 3), each with its offset from the point, for a small static map. */
export function tilesAround(lat: number, lng: number, zoom: number) {
  const t = tileFor(lat, lng, zoom);
  const n = 2 ** zoom;
  const out: { key: string; url: string; dx: number; dy: number }[] = [];
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const x = (((t.x + i) % n) + n) % n;
      const y = t.y + j;
      if (y < 0 || y >= n) continue;
      out.push({ key: `${zoom}/${x}/${y}`, url: `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`, dx: i * TILE - t.px, dy: j * TILE - t.py });
    }
  return out;
}

/** Opens the place in the phone's maps (OpenStreetMap on the web). */
export function mapLink(lat: number, lng: number) {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
}

/** "13.7563° N, 100.5018° E" */
export function formatCoords(lat: number, lng: number) {
  return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(4)}° ${lng >= 0 ? 'E' : 'W'}`;
}
