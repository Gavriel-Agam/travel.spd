import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { keys, useActiveTrip, useExpenses } from '@/api/queries';
import { inputFromExpense } from '@/lib/expenseOrder';
import { reconcileCountries } from '@/lib/expenseCountry';
import { placeKey, reversePlace, validCoords } from '@/lib/location';
import { useUserId } from '@/providers/AuthProvider';
import { useOutbox } from '@/store/outbox';
import { usePrefs } from '@/store/prefs';
import type { Expense } from '@/types/db';

/** OpenStreetMap asks for one lookup a second at most. */
const LOOKUP_GAP_MS = 1100;
/** Places looked up per run (the rest on the next run). */
const MAX_LOOKUPS = 20;
// Trips already checked while the app is open (a run per trip and launch)
const done = new Set<string>();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Once per trip each time the app opens: gives your older expenses of the
 * trip the country they were really added in (see reconcileCountries). The
 * countries of their places are looked up first (online only, a few a run),
 * and each change is sent like any edit, through the queue (offline too).
 */
export function useCountryBackfill() {
  const { trip } = useActiveTrip();
  const userId = useUserId();
  const qc = useQueryClient();
  const expenses = useExpenses(trip?.id);
  const since = useRef(Date.now());
  // Nothing of this trip waiting to be sent (its versions would be out of date)
  const queued = useOutbox((s) => !!trip && s.items.some((i) => i.tripId === trip.id));
  // Only on a copy fetched from the server now, never the one saved on the phone
  const ready = !!trip && !!userId && expenses.isSuccess && !expenses.isFetching && expenses.dataUpdatedAt >= since.current && !queued;
  useEffect(() => {
    if (!ready || !trip || done.has(trip.id) || usePrefs.getState().demo) return;
    done.add(trip.id);
    void (async () => {
      const list: Expense[] = expenses.data ?? [];
      // 1. Countries of the places not looked up yet
      if (onlineManager.isOnline() && usePrefs.getState().saveLocation) {
        const known = usePrefs.getState().placeCountries;
        const cells = new Map<string, { lat: number; lng: number }>();
        for (const e of list) {
          if (e.created_by !== userId || !validCoords(e.lat, e.lng)) continue;
          const key = placeKey(e.lat!, e.lng!);
          if (!known[key] && !cells.has(key)) cells.set(key, { lat: e.lat!, lng: e.lng! });
        }
        let n = 0;
        for (const { lat, lng } of cells.values()) {
          if (n >= MAX_LOOKUPS) break;
          if (n++) await wait(LOOKUP_GAP_MS);
          const found = await reversePlace(lat, lng, 'en');
          if (found?.country) usePrefs.getState().notePlaceCountry(lat, lng, found.country);
        }
      }
      // 2. The changes, sent as edits (on the latest copy: the lookups take a while)
      const latest = qc.getQueryData<Expense[]>(keys.expenses(trip.id)) ?? list;
      const countries = usePrefs.getState().placeCountries;
      const fixes = reconcileCountries(latest, {
        cellCountry: (lat, lng) => countries[placeKey(lat, lng)] ?? null,
        tripCountries: trip.countries ?? [],
        timeZone: trip.timezone,
        userId,
      });
      const outbox = useOutbox.getState();
      if (outbox.items.some((i) => i.tripId === trip.id)) return;
      const byId = new Map(latest.map((e) => [e.id, e]));
      for (const fix of fixes) {
        const e = byId.get(fix.id);
        if (!e) continue;
        const payload = { ...inputFromExpense(e), vat_country: fix.country };
        outbox.queueUpdate({ expenseId: e.id, expectedVersion: e.version, tripId: e.trip_id, createdBy: userId ?? '', queuedAt: new Date().toISOString(), payload, auto: true });
      }
    })();
    // Not stopped by a refetch: the run finishes (it is once per trip anyway)
  }, [ready, trip?.id]);
}
