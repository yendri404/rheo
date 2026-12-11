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

/** Circular low-pass filter so compass noise doesn't make the map icon jitter. */
export function smoothHeading(current: number | null, next: number, alpha = 0.25): number {
  const normalized = normalizeHeading(next);
  if (current === null) return normalized;
  return normalizeHeading(current + shortestAngleDelta(current, normalized) * alpha);
}

/**
 * Frame-rate-independent fluid compass damping with an angular slew-rate cap (`maxDegPerSec`).
 * Behaves identically whether the sensor fires at 10 Hz or 120 Hz, and prevents sudden
 * magnetometer glitches from whipping the icon around in a full circle.
 */
export function dampHeading(
  current: number | null,
  target: number,
  dtMs: number,
  tauMs = 650,
  maxDegPerSec = 90,
): number {
  const normalized = normalizeHeading(target);
  if (current === null) return normalized;
  const clampedDt = Math.max(0, Math.min(dtMs, 2_000));
  const delta = shortestAngleDelta(current, normalized);
  const alpha = 1 - Math.exp(-clampedDt / tauMs);
  const maxStep = (maxDegPerSec * clampedDt) / 1_000;
  const step = Math.max(-maxStep, Math.min(maxStep, delta * alpha));
  return normalizeHeading(current + step);
}

/** True when `next` differs enough from `last` to warrant a state/network update. */
export function shouldEmitHeading(last: number | null, next: number, minDeltaDegrees = 4): boolean {
  if (last === null) return true;
  return Math.abs(shortestAngleDelta(last, next)) >= minDeltaDegrees;
}

/** Geographic bearing in degrees clockwise from North (`[0, 360)`), or `null` if points are too close. */
export function bearingDegrees(from: LatLng, to: LatLng, minMeters = MIN_BEARING_METERS): number | null {
  if (distanceMeters(from, to) < minMeters) return null;
  const lat1 = from.lat * RAD;
  const lat2 = to.lat * RAD;
  const dLng = (to.lng - from.lng) * RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return normalizeHeading(Math.atan2(y, x) * DEG);
}

type OrientationSample = {
  alpha: number | null;
  beta?: number | null;
  gamma?: number | null;
  absolute?: boolean;
  webkitCompassHeading?: number | null;
};

/**
 * Extracts a tilt-compensated compass heading (degrees clockwise from North, `[0, 360)`) from a
 * web `DeviceOrientationEvent`.
 *
 * - On iOS Safari: uses `webkitCompassHeading` (already tilt-compensated by CoreLocation).
 * - On Android Chrome (`deviceorientationabsolute` / `absolute: true`): projects the device's
 *   forward vector `(0, 1, -1)` (halfway between top-of-screen and back-of-phone) through the
 *   W3C Z-X'-Y'' rotation matrix into the horizontal Earth ENU plane so holding the phone flat,
 *   tilted in hand, or upright never suffers Euler gimbal-lock swings.
 */
export function headingFromDeviceOrientation(event: OrientationSample, screenAngle = 0): number | null {
  if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
    return normalizeHeading(event.webkitCompassHeading + screenAngle);
  }
  if (!event.absolute || typeof event.alpha !== 'number' || !Number.isFinite(event.alpha)) {
    return null;
  }

  const hasTilt =
    typeof event.beta === 'number' &&
    Number.isFinite(event.beta) &&
    typeof event.gamma === 'number' &&
    Number.isFinite(event.gamma);

  if (!hasTilt) {
    return normalizeHeading(360 - event.alpha + screenAngle);
  }

  const a = event.alpha * RAD;
  const b = (event.beta as number) * RAD;
  const g = (event.gamma as number) * RAD;

  const sinA = Math.sin(a);
  const cosA = Math.cos(a);
  const sinB = Math.sin(b);
  const cosB = Math.cos(b);
  const sinG = Math.sin(g);
  const cosG = Math.cos(g);

  // R * (0, 1, 0) projected to horizontal (East, North)
  const eastY = -sinA * cosB;
  const northY = cosA * cosB;

  // R * (0, 0, -1) projected to horizontal (East, North)
  const eastNegZ = -cosA * sinG - sinA * sinB * cosG;
  const northNegZ = -sinA * sinG + cosA * sinB * cosG;

  // Screen-normal vertical component (1 when flat face-up, 0 when upright):
  // smoothly blend from +Y (flat) to -Z (upright) so side-roll on an upright mount cannot skew yaw.
  const upZ = cosB * cosG;
  const wY = Math.max(0, Math.min(1, (upZ - 0.35) / 0.45));
  const wNegZ = 1 - wY;

  let east = wY * eastY + wNegZ * eastNegZ;
  let north = wY * northY + wNegZ * northNegZ;

  if (east * east + north * north < 1e-6) {
    east = eastY + eastNegZ;
    north = northY + northNegZ;
  }

  if (east * east + north * north < 1e-6) {
    return normalizeHeading(360 - event.alpha + screenAngle);
  }
  return normalizeHeading(Math.atan2(east, north) * DEG + screenAngle);
}

/**
 * Extracts a tilt-compensated compass heading (`[0, 360)`) from an Earth-referenced ENU quaternion
 * `[x, y, z, w]` (e.g. W3C `AbsoluteOrientationSensor`).
 */
export function headingFromQuaternion(
  quaternion: readonly [number, number, number, number],
  screenAngle = 0,
): number | null {
  const [x, y, z, w] = quaternion;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) {
    return null;
  }
  const eastY = 2 * (x * y - w * z);
  const northY = 1 - 2 * (x * x + z * z);
  const eastNegZ = -2 * (x * z + w * y);
  const northNegZ = -2 * (y * z - w * x);

  const upZ = 1 - 2 * (x * x + y * y);
  const wY = Math.max(0, Math.min(1, (upZ - 0.35) / 0.45));
  const wNegZ = 1 - wY;

  let east = wY * eastY + wNegZ * eastNegZ;
  let north = wY * northY + wNegZ * northNegZ;

  if (east * east + north * north < 1e-6) {
    east = eastY + eastNegZ;
    north = northY + northNegZ;
  }

  if (east * east + north * north < 1e-6) return null;
  return normalizeHeading(Math.atan2(east, north) * DEG + screenAngle);
}
