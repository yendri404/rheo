import { distanceMeters, type LatLng } from '../map/proximity.ts';

/** Body of `POST /location`. Kept free of Expo imports so it runs under `node --test`. */
export type PositionReport = { lat: number; lng: number; heading: number | null };

type Coords = { latitude: number; longitude: number; heading?: number | null };

/** iOS reports -1 (and some devices NaN) when the heading is unknown; the server only accepts 0-360. */
export function toPositionReport({ latitude, longitude, heading }: Coords): PositionReport {
  const valid = typeof heading === 'number' && Number.isFinite(heading) && heading >= 0 && heading <= 360;
  return { lat: latitude, lng: longitude, heading: valid ? heading : null };
}

/**
 * 409: the trip is over. 401/403: no valid driver session. Any of them means tracking is pointless,
 * so the phone stops instead of burning battery and data. Network errors (0) and 5xx are retried
 * naturally by the next position.
 */
export function shouldStopTracking(status: number): boolean {
  return status === 401 || status === 403 || status === 409;
}

/**
 * How often the phone asks the OS for a GPS fix while a trip is open. The OS delivers one this
 * often even when the vehicle is not moving; `shouldReport` decides which ones are sent.
 */
export const GPS_INTERVAL_MS = 1_500;
/** Never report faster than this. Below GPS_INTERVAL_MS on purpose: a fix that arrives a little early must not be dropped. */
export const MIN_REPORT_INTERVAL_MS = 1_200;
/** A fix this far from the last report counts as movement (below it, it is GPS jitter). */
export const MOVED_METERS = 5;
/**
 * A parked driver still reports this often. Without it passengers cannot tell "stopped at a
 * traffic light" from "the driver's phone lost connection", and the map called it outdated.
 */
export const HEARTBEAT_MS = 10_000;
/**
 * Stop re-sending parked heartbeats if neither `watchPosition` nor an active GPS probe has
 * confirmed a fix in this long (wide enough for stationary probes + low-accuracy fallback).
 */
export const HEARTBEAT_EXPIRE_MS = 45_000;
/** Ignore OS-cached fixes older than this when they arrive from `watchPosition` / `getCurrentPosition`. */
export const MAX_FIX_AGE_MS = 60_000;
/** Accuracy above this indicates Approximate Location (iOS 14+ / Android 12+) or coarse IP/Wi-Fi fallback. */
export const COARSE_ACCURACY_METERS = 150;

/** Rejects NaN, out-of-range values, and Null Island (0, 0) emitted by buggy WebViews / mock providers. */
export function isValidCoordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (lat === 0 && lng === 0) return false;
  return true;
}

/** Minimum plausible Unix epoch ms (~2001); smaller values indicate seconds or a monotonic clock. */
const MIN_EPOCH_MS = 1_000_000_000_000;

/** True unless `timestamp` is a valid Unix epoch ms that is older than `MAX_FIX_AGE_MS`. */
export function isFreshFix(timestamp: number | null | undefined, now: number): boolean {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < MIN_EPOCH_MS) return true;
  return now - timestamp <= MAX_FIX_AGE_MS;
}

/** True when the reported accuracy radius is too coarse for precise map pickup tracking. */
export function isCoarseAccuracy(accuracy: number | null | undefined): boolean {
  return typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > COARSE_ACCURACY_METERS;
}

/** True when the latest GPS fix is still recent enough to justify a parked-driver heartbeat. */
export function canSendHeartbeat(lastFixAt: number | null, now: number): boolean {
  return lastFixAt !== null && now - lastFixAt <= HEARTBEAT_EXPIRE_MS;
}

export type SentReport = LatLng & { at: number };

/** Whether a new GPS fix is worth sending, given the last one that was sent. */
export function shouldReport(last: SentReport | null, next: LatLng, now: number): boolean {
  if (!last) return true;
  const elapsed = now - last.at;
  if (elapsed < MIN_REPORT_INTERVAL_MS) return false;
  if (elapsed >= HEARTBEAT_MS) return true;
  return distanceMeters(last, next) >= MOVED_METERS;
}
