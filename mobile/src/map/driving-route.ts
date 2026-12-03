import type { DrivingRoute } from '../api/types';
import { distanceMeters, type LatLng } from './proximity.ts';

export type RouteTarget = { userId: string; lat: number; lng: number };

export type LastRouteSnapshot = {
  targetUserId: string;
  origin: LatLng;
  destination: LatLng;
  coordinates: [number, number][];
  fetchedAtMs: number;
};

/** Re-fetch if the target passenger moves more than this from the cached route's destination. */
const DESTINATION_SHIFT_METERS = 50;
/** Re-fetch if the driver strays this far from the active polyline (off-route reroute). */
const OFF_ROUTE_METERS = 75;
const OFF_ROUTE_MIN_INTERVAL_MS = 15_000;
/** Periodic refresh along the route so remaining distance/ETA stays current without burning quota. */
const PERIODIC_MOVE_METERS = 150;
const PERIODIC_MIN_INTERVAL_MS = 45_000;

/** Minimum distance from a point to any vertex of a `[lng, lat]` polyline. */
export function distanceToPolylineMeters(point: LatLng, coordinates: ReadonlyArray<[number, number]>): number {
  let best = Number.POSITIVE_INFINITY;
  for (const [lng, lat] of coordinates) {
    const d = distanceMeters(point, { lat, lng });
    if (d < best) best = d;
  }
  return best;
}

/**
 * Decides whether to request a fresh driving route from the backend.
 * Designed to stay comfortably inside Google Routes API's free tier by only refreshing
 * on target changes, destination drift, off-route deviation, or significant progress.
 */
export function shouldRefreshRoute(
  last: LastRouteSnapshot | null,
  driverPosition: LatLng,
  target: RouteTarget,
  nowMs: number,
): boolean {
  if (!last) return true;
  if (last.targetUserId !== target.userId) return true;

  const destMoved = distanceMeters(last.destination, target);
  if (destMoved >= DESTINATION_SHIFT_METERS) return true;

  const elapsed = nowMs - last.fetchedAtMs;
  if (last.coordinates.length >= 2 && elapsed >= OFF_ROUTE_MIN_INTERVAL_MS) {
    const offRoute = distanceToPolylineMeters(driverPosition, last.coordinates);
    if (offRoute >= OFF_ROUTE_METERS) return true;
  }

  const driverMoved = distanceMeters(last.origin, driverPosition);
  if (driverMoved >= PERIODIC_MOVE_METERS && elapsed >= PERIODIC_MIN_INTERVAL_MS) return true;

  return false;
}

/** Human-readable Spanish ETA for the map pill (e.g. "1 min", "6 min", "1 h 12 min"). */
export function formatDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`;
}

/** Converts a `DrivingRoute` into a GeoJSON FeatureCollection for MapLibre (native and web). */
export function routeToGeoJson(route: DrivingRoute | null): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  if (!route || route.coordinates.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: route.coordinates,
        },
      },
    ],
  };
}
