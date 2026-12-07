import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import { shouldEmitHeading, smoothHeading } from './heading';

/**
 * Live device compass/gyroscope heading in degrees clockwise from North (`[0, 360)`), or `null`
 * when unavailable. Uses `expo-location`'s fused magnetometer + gyroscope `watchHeadingAsync`.
 * The web build uses `use-device-heading.web.ts`.
 */
export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  const smoothedRef = useRef<number | null>(null);
  const emittedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      smoothedRef.current = null;
      emittedRef.current = null;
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
        const next = smoothHeading(smoothedRef.current, raw, 0.28);
        smoothedRef.current = next;
        if (shouldEmitHeading(emittedRef.current, next, 2)) {
          emittedRef.current = next;
          setHeading(Math.round(next));
        }
      });
      if (cancelled) subscription.remove();
    })().catch(() => {
      // Device/emulator without a magnetometer or gyro: fall back gracefully to null.
    });

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled]);

  return heading;
}
