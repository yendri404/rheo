import { useEffect, useRef, useState } from 'react';
import type { DrivingRoute, DrivingRouteResponse } from '../api/types';
import { shouldRefreshRoute, type LastRouteSnapshot, type RouteTarget } from './driving-route';
import type { LatLng } from './proximity';

export type RouteFetcher = (origin: LatLng, destination: LatLng) => Promise<DrivingRouteResponse>;

/** Short retry backoff on transient network/upstream errors so recovery is quick without spamming. */
const ERROR_BACKOFF_MS = 10_000;
const DISABLED_BACKOFF_MS = 10 * 60_000;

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
  const mountedRef = useRef(true);
  const lastRef = useRef<LastRouteSnapshot | null>(null);
  const inFlightRef = useRef(false);
  const disabledUntilRef = useRef(0);
  const latestTargetIdRef = useRef<string | null>(target?.userId ?? null);
  latestTargetIdRef.current = target?.userId ?? null;
  const fetchRouteRef = useRef(fetchRoute);
  fetchRouteRef.current = fetchRoute;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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

    inFlightRef.current = true;
    const origin = { lat: driverPosition.lat, lng: driverPosition.lng };
    const destination = { lat: target.lat, lng: target.lng };
    const targetUserId = target.userId;

    fetchRouteRef
      .current(origin, destination)
      .then((res) => {
        // Ignore only if unmounted or the driver switched to a different target while this request ran.
        if (!mountedRef.current || latestTargetIdRef.current !== targetUserId) return;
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
          disabledUntilRef.current = Date.now() + (res.reason === 'disabled' ? DISABLED_BACKOFF_MS : ERROR_BACKOFF_MS);
          lastRef.current = null;
          setState({ route: null, targetUserId: null });
        }
      })
      .catch(() => {
        if (!mountedRef.current) return;
        disabledUntilRef.current = Date.now() + ERROR_BACKOFF_MS;
      })
      .finally(() => {
        inFlightRef.current = false;
      });
  }, [driverPosition, target?.userId, target?.lat, target?.lng]);

  return state;
}
