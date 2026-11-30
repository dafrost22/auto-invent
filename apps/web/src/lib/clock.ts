import { useMemo, useSyncExternalStore } from 'react';
import { localDate } from '@auto-invent/core';
import { currentOf } from './current';
import { useStore } from './store';

// One clock for the whole app, so every "now" marker moves together.
const BEAT_MS = 15_000;
let stamp = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const beat = () => {
  stamp = Date.now();
  for (const l of listeners) l();
};

function subscribe(listener: () => void) {
  if (!listeners.size) {
    stamp = Date.now();
    timer = setInterval(beat, BEAT_MS);
    // A tab that was in the background, or a laptop that slept, catches up the moment it is looked at.
    document.addEventListener('visibilitychange', beat);
    window.addEventListener('focus', beat);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', beat);
      window.removeEventListener('focus', beat);
    }
  };
}

/** The time every "now" marker is drawn from: the real clock, or the preview time when one is set. */
export function useNow(): number {
  const real = useSyncExternalStore(subscribe, () => stamp);
  const preview = useStore((s) => s.simNow);
  return preview ?? real;
}

/** Today's plan and where it stands right now. */
export function useCurrent() {
  const now = useNow();
  const week = useStore((s) => s.week);
  const tz = useStore((s) => s.world.tz);
  const preview = useStore((s) => s.simNow !== null);
  const today = localDate(now, tz);
  const day = week?.days.find((d) => d.date === today);
  const current = useMemo(() => currentOf(day, now), [day, now]);
  return { now, today, day, current, preview };
}
