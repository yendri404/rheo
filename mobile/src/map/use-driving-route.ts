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
  const inFlightTargetIdRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);
  const disabledUntilRef = useRef(0);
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
      requestIdRef.current += 1;
      inFlightTargetIdRef.current = null;
      lastRef.current = null;
      setState((prev) => (prev.route === null && prev.targetUserId === null ? prev : { route: null, targetUserId: null }));
      return;
    }

    const targetChanged = lastRef.current !== null && lastRef.current.targetUserId !== target.userId;
    if (targetChanged) {
      lastRef.current = null;
      setState((prev) => (prev.targetUserId === target.userId ? prev : { route: null, targetUserId: null }));
    }

    const nowMs = Date.now();
    if (nowMs < disabledUntilRef.current) return;
    if (inFlightTargetIdRef.current === target.userId) return;
    if (!shouldRefreshRoute(lastRef.current, driverPosition, target, nowMs)) return;

    const requestId = ++requestIdRef.current;
    inFlightTargetIdRef.current = target.userId;
    const origin = { lat: driverPosition.lat, lng: driverPosition.lng };
    const destination = { lat: target.lat, lng: target.lng };
    const targetUserId = target.userId;

    fetchRouteRef
      .current(origin, destination)
      .then((res) => {
        // Ignore if unmounted or superseded by a newer route request (e.g. driver tapped another passenger).
        if (!mountedRef.current || requestIdRef.current !== requestId) return;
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
        if (!mountedRef.current || requestIdRef.current !== requestId) return;
        disabledUntilRef.current = Date.now() + ERROR_BACKOFF_MS;
      })
      .finally(() => {
        if (requestIdRef.current === requestId) {
          inFlightTargetIdRef.current = null;
        }
      });
  }, [driverPosition, target?.userId, target?.lat, target?.lng]);

  return state;
}
