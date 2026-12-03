import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetPerm, notePerm, permState, storedPerm } from '../permissions';
import { currentPosition, resetLastFix } from '../location';

function fakeStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe('remembered permissions', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', fakeStorage());
    vi.stubGlobal('navigator', {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it('remembers and forgets an answer', () => {
    expect(storedPerm('microphone')).toBe('unknown');
    notePerm('microphone', 'denied');
    expect(storedPerm('microphone')).toBe('denied');
    forgetPerm('microphone');
    expect(storedPerm('microphone')).toBe('unknown');
  });

  it('uses the remembered answer where the browser cannot tell', async () => {
    notePerm('geolocation', 'denied');
    expect(await permState('geolocation')).toBe('denied');
  });

  it("the browser's own answer wins; a no changed back to ask is forgotten", async () => {
    notePerm('microphone', 'denied');
    vi.stubGlobal('navigator', { permissions: { query: async () => ({ state: 'prompt' }) } });
    expect(await permState('microphone')).toBe('prompt');
    expect(storedPerm('microphone')).toBe('unknown');
    vi.stubGlobal('navigator', { permissions: { query: async () => ({ state: 'granted' }) } });
    expect(await permState('microphone')).toBe('granted');
    expect(storedPerm('microphone')).toBe('granted');
  });
});

describe('position: ask once, reuse', () => {
  let calls = 0;
  const geo = (ok: boolean) => ({
    getCurrentPosition: (yes: (p: unknown) => void, no: (e: { code: number }) => void) => {
      calls++;
      if (ok) yes({ coords: { latitude: 13.75631, longitude: 100.50182 } });
      else no({ code: 1 });
    },
  });
  beforeEach(() => {
    calls = 0;
    resetLastFix();
    vi.stubGlobal('localStorage', fakeStorage());
    vi.stubGlobal('document', {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reuses a fix from the last 10 minutes without asking the phone again', async () => {
    vi.stubGlobal('navigator', { geolocation: geo(true) });
    expect(await currentPosition()).toEqual({ lat: 13.75631, lng: 100.50182 });
    expect(await currentPosition()).toEqual({ lat: 13.75631, lng: 100.50182 });
    expect(calls).toBe(1);
    expect(storedPerm('geolocation')).toBe('granted');
  });

  it('asks with low accuracy and accepts a fix up to 24 hours old; two callers share one request', async () => {
    let opts: PositionOptions | undefined;
    let answer: ((p: unknown) => void) | null = null;
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: (yes: (p: unknown) => void, _no: unknown, o: PositionOptions) => {
          calls++;
          opts = o;
          answer = yes;
        },
      },
    });
    const a = currentPosition();
    const b = currentPosition();
    await new Promise((r) => setTimeout(r, 0));
    answer!({ coords: { latitude: 1.5, longitude: 2.5 } });
    expect(await a).toEqual({ lat: 1.5, lng: 2.5 });
    expect(await b).toEqual({ lat: 1.5, lng: 2.5 });
    expect(calls).toBe(1);
    expect(opts).toEqual({ enableHighAccuracy: false, timeout: 4000, maximumAge: 24 * 60 * 60 * 1000 });
  });

  it('a quiet refresh never asks before location was allowed', async () => {
    vi.stubGlobal('navigator', { geolocation: geo(true) });
    expect(await currentPosition(6000, { onlyIfAllowed: true })).toBeNull();
    expect(calls).toBe(0);
    // Allowed once (an expense): later quiet refreshes may ask the phone
    expect(await currentPosition()).not.toBeNull();
    resetLastFix();
    expect(await currentPosition(6000, { onlyIfAllowed: true })).not.toBeNull();
    expect(calls).toBe(2);
  });

  it('a live refresh (allowed) only accepts a 5-minute-old fix', async () => {
    let opts: PositionOptions | undefined;
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: (yes: (p: unknown) => void, _no: unknown, o: PositionOptions) => {
          opts = o;
          yes({ coords: { latitude: 1, longitude: 2 } });
        },
      },
    });
    await currentPosition(6000, { live: true });
    expect(opts?.maximumAge).toBe(5 * 60_000);
  });

  it('after a refusal it does not ask again', async () => {
    vi.stubGlobal('navigator', { geolocation: geo(false) });
    expect(await currentPosition()).toBeNull();
    expect(await currentPosition()).toBeNull();
    expect(calls).toBe(1);
    expect(storedPerm('geolocation')).toBe('denied');
  });
});
