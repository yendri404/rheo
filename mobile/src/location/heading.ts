import { distanceMeters, type LatLng } from '../map/proximity.ts';

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
/** Minimum displacement before computing a movement bearing (avoids GPS jitter spinning the icon). */
const MIN_BEARING_METERS = 3;

/** Normalizes any angle in degrees into `[0, 360)`. */
export function normalizeHeading(degrees: number): number {
  const mod = degrees % 360;
  return mod < 0 ? mod + 360 : mod;
}

/** Signed shortest angular difference from `from` to `to`, in `(-180, 180]`. */
export function shortestAngleDelta(from: number, to: number): number {
  const diff = (normalizeHeading(to) - normalizeHeading(from) + 540) % 360 - 180;
  return diff === -180 ? 180 : diff;
}

/** Circular low-pass filter so compass/gyro noise doesn't make the map icon jitter. */
export function smoothHeading(current: number | null, next: number, alpha = 0.25): number {
  const normalized = normalizeHeading(next);
  if (current === null) return normalized;
  return normalizeHeading(current + shortestAngleDelta(current, normalized) * alpha);
}

/** True when `next` differs enough from `last` to warrant a state/network update. */
export function shouldEmitHeading(last: number | null, next: number, minDeltaDegrees = 3): boolean {
  if (last === null) return true;
  return Math.abs(shortestAngleDelta(last, next)) >= minDeltaDegrees;
}

/** Geographic bearing in degrees clockwise from North (`[0, 360)`), or `null` if points are too close. */
export function bearingDegrees(from: LatLng, to: LatLng): number | null {
  if (distanceMeters(from, to) < MIN_BEARING_METERS) return null;
  const lat1 = from.lat * RAD;
  const lat2 = to.lat * RAD;
  const dLng = (to.lng - from.lng) * RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return normalizeHeading(Math.atan2(y, x) * DEG);
}

type OrientationSample = {
  alpha: number | null;
  absolute?: boolean;
  webkitCompassHeading?: number | null;
};

/**
 * Extracts a compass heading (degrees clockwise from North, `[0, 360)`) from a web
 * `DeviceOrientationEvent`. Supports iOS Safari (`webkitCompassHeading`) and Android Chrome
 * (`deviceorientationabsolute` / `absolute: true` alpha).
 */
export function headingFromDeviceOrientation(event: OrientationSample, screenAngle = 0): number | null {
  if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
    return normalizeHeading(event.webkitCompassHeading + screenAngle);
  }
  if (event.absolute && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
    return normalizeHeading(360 - event.alpha + screenAngle);
  }
  return null;
}
