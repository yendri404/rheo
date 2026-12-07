import { useEffect, useRef, useState } from 'react';
import {
  dampHeading,
  headingFromDeviceOrientation,
  headingFromQuaternion,
  shouldEmitHeading,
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

/** Calm liquid-compass damping (ms) and max turn speed (deg/s) so magnetic glitches can't spin the icon. */
const DAMPING_TAU_MS = 650;
const MAX_SLEW_DEG_PER_SEC = 90;
/** Ignore tiny hand-tremor jitter before feeding the damper. */
const INPUT_DEADBAND_DEG = 5;
/** Local UI update cadence (~7 Hz); network sends are throttled separately (1 s driver / 2 s passenger). */
const MIN_EMIT_INTERVAL_MS = 140;
const MIN_EMIT_DELTA_DEG = 6;

function currentScreenAngle(): number {
  if (typeof window === 'undefined') return 0;
  const angle = window.screen?.orientation?.angle;
  return typeof angle === 'number' && Number.isFinite(angle) ? angle : 0;
}

/**
 * Web compass heading hook: uses Earth-referenced compass sensors with 3D tilt compensation
 * and fluid damping so holding the phone at any angle stays steady and synced to true North.
 *
 * Priority:
 * 1. W3C `AbsoluteOrientationSensor` (Android Chrome hardware-fused quaternion compass, zero gimbal lock)
 * 2. `deviceorientationabsolute` (Android Chrome) / `webkitCompassHeading` (iOS Safari) with 3D tilt compensation
 */
export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  const smoothedRef = useRef<number | null>(null);
  const lastSampleAtRef = useRef<number>(0);
  const emittedRef = useRef<{ heading: number | null; at: number }>({ heading: null, at: 0 });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      smoothedRef.current = null;
      lastSampleAtRef.current = 0;
      emittedRef.current = { heading: null, at: 0 };
      setHeading(null);
      return;
    }

    let disposed = false;
    let sensor: AbsoluteOrientationSensorLike | null = null;
    let listeningOrientation = false;
    let receivedAbsolute = false;
    let onFirstGesture: (() => void) | null = null;

    const pushRawHeading = (raw: number | null) => {
      if (disposed || raw === null || !Number.isFinite(raw)) return;
      const now = performance.now();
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
        const rounded = Math.round(next) % 360;
        emittedRef.current = { heading: rounded, at: now };
        setHeading(rounded);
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
          const instance = new SensorCtor({ frequency: 10, referenceFrame: 'device' });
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
          // If the sensor never yields a reading (e.g. blocked by Permissions Policy), fall back.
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
