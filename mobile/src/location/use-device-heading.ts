import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import { dampHeading, normalizeHeading, shortestAngleDelta } from './heading';

/** Smooth liquid-compass time constant (ms) driven at 60 fps by requestAnimationFrame. */
const DAMPING_TAU_MS = 380;
/** Caps max angular speed so sudden magnetometer glitches can't whip the icon around. */
const MAX_SLEW_DEG_PER_SEC = 140;
/** Stop the animation loop once within this tolerance of the filtered target (0% idle CPU). */
const SETTLE_EPSILON_DEG = 0.2;
const RAW_WINDOW_SIZE = 5;

function circularMean(samples: number[]): number {
  let sinSum = 0;
  let cosSum = 0;
  for (const deg of samples) {
    const rad = (deg * Math.PI) / 180;
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
  }
  return normalizeHeading((Math.atan2(sinSum, cosSum) * 180) / Math.PI);
}

/**
 * Live tilt-compensated compass heading in degrees clockwise from North (`[0, 360)`), or `null`
 * when unavailable. Averages raw OS compass jitter and glides at 60 fps via `requestAnimationFrame`.
 * The web build uses `use-device-heading.web.ts`.
 */
export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  const rawWindowRef = useRef<number[]>([]);
  const targetRef = useRef<number | null>(null);
  const displayRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastFrameAtRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled) {
      rawWindowRef.current = [];
      targetRef.current = null;
      displayRef.current = null;
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      setHeading(null);
      return;
    }

    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      const target = targetRef.current;
      const current = displayRef.current;
      if (target === null || current === null) {
        frameRef.current = null;
        return;
      }

      const now = Date.now();
      const dt = lastFrameAtRef.current > 0 ? Math.min(64, Math.max(4, now - lastFrameAtRef.current)) : 16;
      lastFrameAtRef.current = now;

      const delta = shortestAngleDelta(current, target);
      if (Math.abs(delta) <= SETTLE_EPSILON_DEG) {
        displayRef.current = target;
        setHeading(target);
        frameRef.current = null;
        return;
      }

      const next = dampHeading(current, target, dt, DAMPING_TAU_MS, MAX_SLEW_DEG_PER_SEC);
      displayRef.current = next;
      setHeading(next);
      frameRef.current = requestAnimationFrame(tick);
    };

    const ensureLoop = () => {
      if (frameRef.current === null && !cancelled) {
        lastFrameAtRef.current = Date.now();
        frameRef.current = requestAnimationFrame(tick);
      }
    };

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
        const normalized = normalizeHeading(raw);
        const win = rawWindowRef.current;
        win.push(normalized);
        if (win.length > RAW_WINDOW_SIZE) win.shift();
        const averaged = circularMean(win);
        targetRef.current = averaged;

        if (displayRef.current === null) {
          displayRef.current = averaged;
          setHeading(averaged);
          return;
        }
        if (Math.abs(shortestAngleDelta(displayRef.current, averaged)) > SETTLE_EPSILON_DEG) {
          ensureLoop();
        }
      });
      if (cancelled) subscription.remove();
    })().catch(() => {
      // Device/emulator without a compass: fall back gracefully to null.
    });

    return () => {
      cancelled = true;
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      subscription?.remove();
    };
  }, [enabled]);

  return heading;
}
