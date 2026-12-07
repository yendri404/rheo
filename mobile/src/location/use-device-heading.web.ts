import { useEffect, useRef, useState } from 'react';
import {
  dampHeading,
  headingFromDeviceOrientation,
  headingFromQuaternion,
  normalizeHeading,
  shortestAngleDelta,
} from './heading';

type IOSDeviceOrientationEvent = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

type ExtendedOrientationEvent = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
};

type AbsoluteOrientationSensorLike = {
  quaternion?: readonly [number, number, number, number] | null;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  start: () => void;
  stop: () => void;
};

type AbsoluteOrientationSensorCtor = new (options?: {
  frequency?: number;
  referenceFrame?: 'device' | 'screen';
}) => AbsoluteOrientationSensorLike;

/** Smooth liquid-compass time constant (ms) driven at 60 fps by requestAnimationFrame. */
const DAMPING_TAU_MS = 380;
/** Caps max angular speed so sudden magnetometer glitches can't whip the icon around. */
const MAX_SLEW_DEG_PER_SEC = 140;
/** Stop the animation loop once within this tolerance of the filtered target (0% idle CPU). */
const SETTLE_EPSILON_DEG = 0.15;
/** Circular moving-average window on raw sensor samples to remove high-frequency jitter smoothly. */
const RAW_WINDOW_SIZE = 6;

function currentScreenAngle(): number {
  if (typeof window === 'undefined') return 0;
  const angle = window.screen?.orientation?.angle;
  return typeof angle === 'number' && Number.isFinite(angle) ? angle : 0;
}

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
 * Web compass heading hook: reads Earth-referenced compass sensors with 3D tilt compensation,
 * averages raw sensor jitter, and glides the displayed angle at 60 fps via `requestAnimationFrame`
 * so rotation is silky-smooth with zero stepping or deadband jerks.
 */
export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  const rawWindowRef = useRef<number[]>([]);
  const targetRef = useRef<number | null>(null);
  const displayRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastFrameAtRef = useRef<number>(0);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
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

    let disposed = false;
    let sensor: AbsoluteOrientationSensorLike | null = null;
    let listeningOrientation = false;
    let receivedAbsolute = false;
    let onFirstGesture: (() => void) | null = null;

    const tick = (now: number) => {
      if (disposed) return;
      const target = targetRef.current;
      const current = displayRef.current;
      if (target === null || current === null) {
        frameRef.current = null;
        return;
      }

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
      if (frameRef.current === null && !disposed) {
        lastFrameAtRef.current = performance.now();
        frameRef.current = requestAnimationFrame(tick);
      }
    };

    const pushRawHeading = (raw: number | null) => {
      if (disposed || raw === null || !Number.isFinite(raw)) return;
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
    };

    const handleOrientation = (event: ExtendedOrientationEvent, forceAbsolute: boolean) => {
      if (disposed) return;
      if (forceAbsolute) receivedAbsolute = true;
      else if (receivedAbsolute && typeof event.webkitCompassHeading !== 'number') return;

      pushRawHeading(
        headingFromDeviceOrientation(
          {
            alpha: event.alpha,
            beta: event.beta,
            gamma: event.gamma,
            absolute: forceAbsolute || event.absolute,
            webkitCompassHeading: event.webkitCompassHeading,
          },
          currentScreenAngle(),
        ),
      );
    };

    const onAbsolute = (e: Event) => handleOrientation(e as ExtendedOrientationEvent, true);
    const onStandard = (e: Event) => handleOrientation(e as ExtendedOrientationEvent, false);

    const startOrientationFallback = () => {
      if (listeningOrientation || disposed || typeof DeviceOrientationEvent === 'undefined') return;
      listeningOrientation = true;
      window.addEventListener('deviceorientationabsolute', onAbsolute, true);
      window.addEventListener('deviceorientation', onStandard, true);
    };

    const startSensors = () => {
      if (disposed) return;
      const SensorCtor = (window as unknown as { AbsoluteOrientationSensor?: AbsoluteOrientationSensorCtor })
        .AbsoluteOrientationSensor;
      if (typeof SensorCtor === 'function') {
        try {
          const instance = new SensorCtor({ frequency: 30, referenceFrame: 'device' });
          let gotReading = false;
          const onReading = () => {
            gotReading = true;
            if (instance.quaternion) {
              pushRawHeading(headingFromQuaternion(instance.quaternion, currentScreenAngle()));
            }
          };
          const onError = () => {
            try {
              instance.stop();
            } catch {
              // ignore
            }
            sensor = null;
            startOrientationFallback();
          };
          instance.addEventListener('reading', onReading);
          instance.addEventListener('error', onError);
          instance.start();
          sensor = instance;
          setTimeout(() => {
            if (!disposed && !gotReading && sensor === instance) {
              onError();
            }
          }, 1_500);
          return;
        } catch {
          // Fall back to DeviceOrientationEvent below.
        }
      }
      startOrientationFallback();
    };

    const requestPermission =
      typeof DeviceOrientationEvent !== 'undefined'
        ? (DeviceOrientationEvent as IOSDeviceOrientationEvent).requestPermission
        : undefined;

    if (typeof requestPermission === 'function') {
      onFirstGesture = () => {
        if (onFirstGesture) {
          window.removeEventListener('touchend', onFirstGesture, true);
          window.removeEventListener('click', onFirstGesture, true);
          onFirstGesture = null;
        }
        requestPermission()
          .then((result) => {
            if (result === 'granted') startOrientationFallback();
          })
          .catch(() => {});
      };
      window.addEventListener('touchend', onFirstGesture, { capture: true, passive: true });
      window.addEventListener('click', onFirstGesture, { capture: true, passive: true });
    } else {
      startSensors();
    }

    return () => {
      disposed = true;
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      if (onFirstGesture) {
        window.removeEventListener('touchend', onFirstGesture, true);
        window.removeEventListener('click', onFirstGesture, true);
      }
      if (sensor) {
        try {
          sensor.stop();
        } catch {
          // ignore
        }
        sensor = null;
      }
      if (listeningOrientation) {
        window.removeEventListener('deviceorientationabsolute', onAbsolute, true);
        window.removeEventListener('deviceorientation', onStandard, true);
      }
    };
  }, [enabled]);

  return heading;
}
