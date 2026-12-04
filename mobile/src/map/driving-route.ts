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

function polylineLengthMeters(coords: ReadonlyArray<[number, number]>): number {
  let total = 0;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const a = coords[i]!;
    const b = coords[i + 1]!;
    total += distanceMeters({ lat: a[1], lng: a[0] }, { lat: b[1], lng: b[0] });
  }
  return total;
}

/**
 * Trims already-driven segments behind `driverPosition` and anchors the route start at the driver's
 * current position, scaling remaining road distance and ETA proportionally with zero extra API calls.
 */
export function trimRouteToDriver(route: DrivingRoute, driverPosition: LatLng | null): DrivingRoute {
  const coords = route.coordinates;
  if (!driverPosition || coords.length < 2) return route;

  let bestSeg = 0;
  let bestProj: [number, number] = coords[0]!;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < coords.length - 1; i += 1) {
    const [aLng, aLat] = coords[i]!;
    const [bLng, bLat] = coords[i + 1]!;
    const cosLat = Math.cos((((aLat + bLat) / 2) * Math.PI) / 180);
    const abX = (bLng - aLng) * cosLat;
    const abY = bLat - aLat;
    const apX = (driverPosition.lng - aLng) * cosLat;
    const apY = driverPosition.lat - aLat;
    const lenSq = abX * abX + abY * abY;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, (apX * abX + apY * abY) / lenSq)) : 0;
    const projLng = aLng + (bLng - aLng) * t;
    const projLat = aLat + (bLat - aLat) * t;
    const dist = distanceMeters(driverPosition, { lat: projLat, lng: projLng });
    // Prefer the further-along segment on ties (e.g. when sitting right on a shared vertex).
    if (dist <= bestDist) {
      bestDist = dist;
      bestSeg = i;
      bestProj = [projLng, projLat];
    }
  }

  const trimmed: [number, number][] = [[driverPosition.lng, driverPosition.lat]];
  if (bestDist > 5) trimmed.push(bestProj);
  for (let i = bestSeg + 1; i < coords.length; i += 1) {
    trimmed.push(coords[i]!);
  }
  if (trimmed.length < 2) trimmed.push(coords[coords.length - 1]!);

  const remainingMeters = Math.round(polylineLengthMeters(trimmed));
  const ratio = route.distanceMeters > 0 ? Math.min(1, remainingMeters / route.distanceMeters) : 0;
  const remainingSeconds = Math.round(route.durationSeconds * ratio);

  return {
    distanceMeters: remainingMeters,
    durationSeconds: remainingSeconds,
    coordinates: trimmed,
  };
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
