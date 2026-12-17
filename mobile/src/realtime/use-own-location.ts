import * as Location from 'expo-location';
import { useCallback, useEffect, useState } from 'react';
import { isValidCoordinate } from '../location/position-report';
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
  const [issue, setIssue] = useState<LocationIssue>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setIssue(null);
    setHint(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setPosition(null);
      setAccuracy(null);
      setIssue(null);
      setHint(null);
      return;
    }
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (cancelled) return;
      if (!servicesEnabled) {
        setPosition(null);
        setAccuracy(null);
        setIssue('signal-lost');
        setHint('Activa el GPS (ubicación) en los ajustes de tu teléfono para poder unirte a la ruta.');
        return;
      }
      const { granted } = await Location.requestForegroundPermissionsAsync();
      if (cancelled) return;
      if (!granted) {
        setPosition(null);
        setAccuracy(null);
        setIssue('denied');
        setHint(null);
        return;
      }
      setIssue(null);
      setHint(null);
      subscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 5_000 },
        ({ coords }) => {
          if (!isValidCoordinate(coords.latitude, coords.longitude)) return;
          setPosition({ lat: coords.latitude, lng: coords.longitude });
          setAccuracy(typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) ? coords.accuracy : null);
          setIssue(null);
          setHint(null);
        },
      );
      if (cancelled) subscription.remove();
    })().catch(() => {
      if (!cancelled) {
        setPosition(null);
        setAccuracy(null);
        setIssue('signal-lost');
        setHint('No se pudo activar el GPS. Verifica que la ubicación esté encendida e inténtalo de nuevo.');
      }
    });
    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [enabled, attempt]);

  return {
    position,
    accuracy,
    denied: issue === 'denied',
    issue,
    hint,
    retry,
  };
}
