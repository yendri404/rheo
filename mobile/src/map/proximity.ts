// Pure proximity rules (no React, no platform APIs) so they can be unit-tested with `node --test`.

export type LatLng = { lat: number; lng: number };

/** The driver counts as "near" within this distance: notify once and highlight the map. */
export const NEAR_METERS = 200;
/** Only counts as far again beyond this, so GPS jitter around 200 m does not flicker the border. */
export const FAR_METERS = 250;
/** Distance at which the driver automatically confirms a waiting passenger as picked up. */
export const AUTO_PICKUP_METERS = 10;
/**
 * Maximum acceptable GPS accuracy radius (meters) for auto-pickup. Prevents Approximate Location
 * (iOS 14+ / Android 12+) or shared Wi-Fi/cell-tower fixes from falsely confirming a distant passenger.
 */
export const MAX_AUTO_PICKUP_ACCURACY_METERS = 25;

const EARTH_RADIUS_METERS = 6_371_008.8;

/** Great-circle (haversine) distance in meters. */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type ProximityState = {
  near: boolean;
  /** Already notified during this trip: never notify twice for the same trip. */
  notified: boolean;
};

export const INITIAL_PROXIMITY: ProximityState = { near: false, notified: false };

/** Advances the proximity state with a new distance (null = unknown, e.g. no GPS fix). */
export function nextProximity(state: ProximityState, distance: number | null): { state: ProximityState; notify: boolean } {
  if (distance === null) return { state: { ...state, near: false }, notify: false };
  const near = state.near ? distance <= FAR_METERS : distance < NEAR_METERS;
  const notify = near && !state.notified;
  const next = { near, notified: state.notified || notify };
  return { state: next.near === state.near && next.notified === state.notified ? state : next, notify };
}

export type PositionedPoint = LatLng & { accuracy?: number | null };

function hasUsableAutoPickupAccuracy(point: PositionedPoint): boolean {
  if (point.accuracy === undefined || point.accuracy === null) return true;
  return Number.isFinite(point.accuracy) && point.accuracy > 0 && point.accuracy <= MAX_AUTO_PICKUP_ACCURACY_METERS;
}

/**
 * Returns the userIds of unconfirmed passengers who have a known GPS position within
 * `thresholdMeters` of the driver and are not already being confirmed.
 * Skips auto-confirmation when either fix reports coarse accuracy (> MAX_AUTO_PICKUP_ACCURACY_METERS).
 */
export function passengersToAutoConfirm(
  driver: PositionedPoint | null,
  passengers: ReadonlyArray<{ userId: string; confirmed: boolean }>,
  locations: Readonly<Record<string, PositionedPoint | undefined>>,
  inFlight: ReadonlySet<string>,
  thresholdMeters = AUTO_PICKUP_METERS,
): string[] {
  if (!driver || !hasUsableAutoPickupAccuracy(driver)) return [];
  const due: string[] = [];
  for (const passenger of passengers) {
    if (passenger.confirmed || inFlight.has(passenger.userId)) continue;
    const position = locations[passenger.userId];
    if (!position || !hasUsableAutoPickupAccuracy(position)) continue;
    if (distanceMeters(driver, position) <= thresholdMeters) due.push(passenger.userId);
  }
  return due;
}

/** Finds the closest passenger to `driver`, or null if driver or passengers are unavailable. */
export function nearestPassenger<T extends LatLng>(
  driver: LatLng | null,
  passengers: ReadonlyArray<T>,
): { passenger: T; distanceMeters: number } | null {
  if (!driver || passengers.length === 0) return null;
  let best: T | null = null;
  let bestDistance = Infinity;
  for (const passenger of passengers) {
    const dist = distanceMeters(driver, passenger);
    if (dist < bestDistance) {
      bestDistance = dist;
      best = passenger;
    }
  }
  return best ? { passenger: best, distanceMeters: bestDistance } : null;
}

/** Human-readable short distance for driving UI (e.g. "85 m" or "1.4 km"). */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}
