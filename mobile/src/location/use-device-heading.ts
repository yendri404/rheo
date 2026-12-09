import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import { dampHeading, shouldEmitHeading } from './heading';

/** Responsive fluid compass damping (ms) and max turn speed (deg/s) so turns track crisply without magnetic whips. */
const DAMPING_TAU_MS = 280;
const MAX_SLEW_DEG_PER_SEC = 180;
/** Ignore tiny hand-tremor jitter before feeding the damper (keeps the needle steady at rest). */
const INPUT_DEADBAND_DEG = 3;
/** Smooth 30 Hz local UI updates while moving; network sends stay throttled separately (1 s driver / 2 s passenger). */
const MIN_EMIT_INTERVAL_MS = 33;
const MIN_EMIT_DELTA_DEG = 0.5;

/**
 * Live tilt-compensated compass heading in degrees clockwise from North (`[0, 360)`), or `null`
 * when unavailable. Uses `expo-location`'s OS compass (`watchHeadingAsync`) with fluid damping.
 * The web build uses `use-device-heading.web.ts`.
 */
export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  const smoothedRef = useRef<number | null>(null);
  const lastSampleAtRef = useRef<number>(0);
  const emittedRef = useRef<{ heading: number | null; at: number }>({ heading: null, at: 0 });

  useEffect(() => {
    if (!enabled) {
      smoothedRef.current = null;
      lastSampleAtRef.current = 0;
      emittedRef.current = { heading: null, at: 0 };
      setHeading(null);
      return;
    }

    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;

    (async () => {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (cancelled) return;
      if (status !== 'granted') {
        const req = await Location.requestForegroundPermissionsAsync();
        if (cancelled || !req.granted) return;
      }
      subscription = await Location.watchHeadingAsync((sample) => {
        const raw = sample.trueHeading >= 0 ? sample.trueHeading : sample.magHeading >= 0 ? sample.magHeading : null;
        if (raw === null || !Number.isFinite(raw)) return;
        const now = Date.now();
        const dt = lastSampleAtRef.current > 0 ? now - lastSampleAtRef.current : DAMPING_TAU_MS;
        lastSampleAtRef.current = now;
        if (smoothedRef.current !== null && !shouldEmitHeading(smoothedRef.current, raw, INPUT_DEADBAND_DEG)) {
          return;
        }
        const next = dampHeading(smoothedRef.current, raw, dt, DAMPING_TAU_MS, MAX_SLEW_DEG_PER_SEC);
        smoothedRef.current = next;

        const sinceEmit = now - emittedRef.current.at;
        if (
          emittedRef.current.heading === null ||
          (sinceEmit >= MIN_EMIT_INTERVAL_MS &&
            shouldEmitHeading(emittedRef.current.heading, next, MIN_EMIT_DELTA_DEG))
        ) {
          emittedRef.current = { heading: next, at: now };
          setHeading(next);
        }
      });
      if (cancelled) subscription.remove();
    })().catch(() => {
      // Device/emulator without a compass: fall back gracefully to null.
    });

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled]);

  return heading;
}
