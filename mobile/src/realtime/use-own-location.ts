import * as Location from 'expo-location';
import { useCallback, useEffect, useState } from 'react';
import type { LocationIssue } from '../location/web-geolocation';
import type { LatLng } from '../map/proximity';

export type OwnLocation = {
  position: LatLng | null;
  accuracy: number | null;
  denied: boolean;
  issue: LocationIssue;
  hint: string | null;
  retry: () => void;
  /** Temporary diagnostics string for live Safari/PWA geolocation debugging. */
  debug?: string | null;
};

/**
 * The passenger's own position (native). The web build uses use-own-location.web.ts.
 */
export function useOwnLocation(enabled: boolean): OwnLocation {
  const [position, setPosition] = useState<LatLng | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [denied, setDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setDenied(false);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setPosition(null);
      setAccuracy(null);
      setDenied(false);
      return;
    }
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      const { granted } = await Location.requestForegroundPermissionsAsync();
      if (cancelled) return;
      if (!granted) {
        setDenied(true);
        return;
      }
      setDenied(false);
      subscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 5_000 },
        ({ coords }) => {
          setPosition({ lat: coords.latitude, lng: coords.longitude });
          setAccuracy(typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) ? coords.accuracy : null);
        },
      );
      if (cancelled) subscription.remove();
    })().catch(() => {
      if (!cancelled) setDenied(true);
    });
    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled, attempt]);

  return {
    position,
    accuracy,
    denied,
    issue: denied ? 'denied' : null,
    hint: null,
    retry,
  };
}
