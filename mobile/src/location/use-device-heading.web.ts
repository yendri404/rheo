import { useEffect, useRef, useState } from 'react';
import { headingFromDeviceOrientation, shouldEmitHeading, smoothHeading } from './heading';

type IOSDeviceOrientationEvent = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

type ExtendedOrientationEvent = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
};

function currentScreenAngle(): number {
  if (typeof window === 'undefined') return 0;
  const angle = window.screen?.orientation?.angle;
  return typeof angle === 'number' && Number.isFinite(angle) ? angle : 0;
}

/**
 * Web version of `useDeviceHeading`: reads the phone's compass/gyroscope via
 * `deviceorientationabsolute` (Android Chrome) or `webkitCompassHeading` (iOS Safari).
 * On iOS 13+, where `DeviceOrientationEvent.requestPermission` requires a user gesture,
 * permission is requested automatically on the first tap while the map is active.
 */
export function useDeviceHeading(enabled: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  const smoothedRef = useRef<number | null>(null);
  const emittedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      smoothedRef.current = null;
      emittedRef.current = null;
      setHeading(null);
      return;
    }

    let disposed = false;
    let listening = false;
    let receivedAbsolute = false;

    const handleSample = (event: ExtendedOrientationEvent, forceAbsolute: boolean) => {
      if (disposed) return;
      if (forceAbsolute) receivedAbsolute = true;
      else if (receivedAbsolute && typeof event.webkitCompassHeading !== 'number') return;

      const raw = headingFromDeviceOrientation(
        {
          alpha: event.alpha,
          absolute: forceAbsolute || event.absolute,
          webkitCompassHeading: event.webkitCompassHeading,
        },
        currentScreenAngle(),
      );
      if (raw === null) return;
      const next = smoothHeading(smoothedRef.current, raw, 0.28);
      smoothedRef.current = next;
      if (shouldEmitHeading(emittedRef.current, next, 2)) {
        emittedRef.current = next;
        setHeading(Math.round(next));
      }
    };

    const onAbsolute = (e: Event) => handleSample(e as ExtendedOrientationEvent, true);
    const onStandard = (e: Event) => handleSample(e as ExtendedOrientationEvent, false);

    const startListening = () => {
      if (listening || disposed) return;
      listening = true;
      window.addEventListener('deviceorientationabsolute', onAbsolute, true);
      window.addEventListener('deviceorientation', onStandard, true);
    };

    const requestPermission = (DeviceOrientationEvent as IOSDeviceOrientationEvent).requestPermission;
    let onFirstGesture: (() => void) | null = null;

    if (typeof requestPermission === 'function') {
      onFirstGesture = () => {
        if (onFirstGesture) {
          window.removeEventListener('touchend', onFirstGesture, true);
          window.removeEventListener('click', onFirstGesture, true);
          onFirstGesture = null;
        }
        requestPermission()
          .then((result) => {
            if (result === 'granted') startListening();
          })
          .catch(() => {});
      };
      window.addEventListener('touchend', onFirstGesture, { capture: true, passive: true });
      window.addEventListener('click', onFirstGesture, { capture: true, passive: true });
    } else {
      startListening();
    }

    return () => {
      disposed = true;
      if (onFirstGesture) {
        window.removeEventListener('touchend', onFirstGesture, true);
        window.removeEventListener('click', onFirstGesture, true);
      }
      if (listening) {
        window.removeEventListener('deviceorientationabsolute', onAbsolute, true);
        window.removeEventListener('deviceorientation', onStandard, true);
      }
    };
  }, [enabled]);

  return heading;
}
