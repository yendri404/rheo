import { useEffect, useRef, useState } from 'react';
import type { DrivingRoute, DrivingRouteResponse } from '../api/types';
import { shouldRefreshRoute, type LastRouteSnapshot, type RouteTarget } from './driving-route';
import type { LatLng } from './proximity';

export type RouteFetcher = (origin: LatLng, destination: LatLng) => Promise<DrivingRouteResponse>;

/** Pause retries after a failure or quota limit so the client never spams the backend. */
const BACKOFF_MS = 60_000;

/**
 * Fetches and caches the driving route from the driver to the active target passenger via the
 * backend proxy. Works identically on Native (Android/iOS) and Web PWA.
 */
export function useDrivingRoute(
  driverPosition: LatLng | null,
  target: RouteTarget | null,
  fetchRoute?: RouteFetcher,
): { route: DrivingRoute | null; targetUserId: string | null } {
  const [state, setState] = useState<{ route: DrivingRoute | null; targetUserId: string | null }>({
    route: null,
    targetUserId: null,
  });
  const lastRef = useRef<LastRouteSnapshot | null>(null);
  const inFlightRef = useRef(false);
  const disabledUntilRef = useRef(0);
  const fetchRouteRef = useRef(fetchRoute);
  fetchRouteRef.current = fetchRoute;

  useEffect(() => {
    if (!driverPosition || !target || !fetchRouteRef.current) {
      lastRef.current = null;
      setState((prev) => (prev.route === null && prev.targetUserId === null ? prev : { route: null, targetUserId: null }));
      return;
    }

    const nowMs = Date.now();
    if (nowMs < disabledUntilRef.current) return;
    if (inFlightRef.current) return;
    if (!shouldRefreshRoute(lastRef.current, driverPosition, target, nowMs)) return;

    let cancelled = false;
    inFlightRef.current = true;
    const origin = { lat: driverPosition.lat, lng: driverPosition.lng };
    const destination = { lat: target.lat, lng: target.lng };
    const targetUserId = target.userId;

    fetchRouteRef
      .current(origin, destination)
      .then((res) => {
        if (cancelled) return;
        if (res.route) {
          lastRef.current = {
            targetUserId,
            origin,
            destination,
            coordinates: res.route.coordinates,
            fetchedAtMs: Date.now(),
          };
          setState({ route: res.route, targetUserId });
        } else {
          // Disabled or monthly free-tier cap reached: stop polling for a while and keep the map clean.
          disabledUntilRef.current = Date.now() + (res.reason === 'disabled' ? 10 * 60_000 : BACKOFF_MS);
          lastRef.current = null;
          setState({ route: null, targetUserId: null });
        }
      })
      .catch(() => {
        if (cancelled) return;
        disabledUntilRef.current = Date.now() + BACKOFF_MS;
      })
      .finally(() => {
        inFlightRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [driverPosition, target?.userId, target?.lat, target?.lng]);

  return state;
}
