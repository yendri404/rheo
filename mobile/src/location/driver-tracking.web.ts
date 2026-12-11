import { ApiError, authenticatedApi } from '../api/client';
import { readStoredToken } from '../session/stored-session';
import { isDriverWsConnected, publishLocalDriverPosition, touchLocalDriverFixAt } from './driver-position-store';
import { createGpsFixFilter } from './gps-filter';
import {
  canSendHeartbeat,
  HEARTBEAT_MS,
  isCoarseAccuracy,
  isFreshFix,
  isValidCoordinate,
  shouldReport,
  shouldStopTracking,
  toPositionReport,
  type SentReport,
} from './position-report';
import {
  acquireScreenWakeLock,
  detectWebLocationEnvironment,
  observeGeolocationPermission,
  recoveryHintForIssue,
  type LocationIssue,
  type WakeLockHandle,
} from './web-geolocation';

/** Web build: browsers cannot track in the background, so the driver is shared only while the tab is open. */
export type TrackingMode = 'background' | 'foreground' | 'denied';
export type TrackingState = { mode: TrackingMode | null; issue: LocationIssue; hint: string | null };

type StateListener = (state: TrackingState) => void;

const HIGH_ACCURACY_OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 1_000, timeout: 25_000 };
const LOW_ACCURACY_OPTIONS: PositionOptions = { enableHighAccuracy: false, maximumAge: 10_000, timeout: 20_000 };
/**
 * Browsers (especially Firefox Android) keep `watchPosition` silent while stationary.
 * After this much silence, actively probe `getCurrentPosition` before concluding GPS is lost.
 */
const GPS_PROBE_AFTER_MS = 18_000;

let watchId: number | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let onVisible: (() => void) | null = null;
let onPageShow: ((event: PageTransitionEvent) => void) | null = null;
let unobservePermission: (() => void) | null = null;
let wakeLock: WakeLockHandle | null = null;
let latest: GeolocationCoordinates | null = null;
let lastFixAt: number | null = null;
let lastSent: SentReport | null = null;
let probeInFlight = false;
let gpsLost = false;
// Monotonic counter: a 409/401 from an earlier trip or watch restart must never stop a newer one.
let generation = 0;
const gpsFilter = createGpsFixFilter();

let trackingState: TrackingState = { mode: null, issue: null, hint: null };
const stateListeners = new Set<StateListener>();

function emitState(next: TrackingState): void {
  if (trackingState.mode === next.mode && trackingState.issue === next.issue && trackingState.hint === next.hint) {
    return;
  }
  trackingState = next;
  for (const listener of stateListeners) listener(next);
}

export function subscribeDriverTracking(listener: StateListener): () => void {
  listener(trackingState);
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function clearRuntimeResources(): void {
  if (watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
    navigator.geolocation.clearWatch(watchId);
  }
  if (heartbeat !== null) clearInterval(heartbeat);
  if (onVisible && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  if (onPageShow && typeof window !== 'undefined') window.removeEventListener('pageshow', onPageShow);
  unobservePermission?.();
  wakeLock?.release();
  watchId = null;
  heartbeat = null;
  onVisible = null;
  onPageShow = null;
  unobservePermission = null;
  wakeLock = null;
}

/**
 * HTTP fallback sender: only fires when `/ws/location` is NOT open (WS-primary transport on web).
 * Stops sending heartbeats once GPS is confirmed lost or silent past `HEARTBEAT_EXPIRE_MS`.
 */
function maybeSendHttpFallback(runGeneration: number): void {
  const now = Date.now();
  if (gpsLost || !canSendHeartbeat(lastFixAt, now)) return;
  if (!latest || isDriverWsConnected()) return;
  const next = { lat: latest.latitude, lng: latest.longitude };
  if (!shouldReport(lastSent, next, now)) return;
  lastSent = { ...next, at: now };
  void sendPosition(latest, runGeneration);
}

export async function startDriverTracking(): Promise<TrackingMode> {
  const env = detectWebLocationEnvironment();
  if (!env.secureContext) {
    const issue: LocationIssue = 'insecure';
    emitState({ mode: 'denied', issue, hint: recoveryHintForIssue(issue, 'driver', env) });
    return 'denied';
  }
  if (!env.supported) {
    const issue: LocationIssue = 'unsupported';
    emitState({ mode: 'denied', issue, hint: recoveryHintForIssue(issue, 'driver', env) });
    return 'denied';
  }

  // Tear down any previous watch/listeners cleanly before starting a fresh generation.
  clearRuntimeResources();
  gpsFilter.reset();
  generation += 1;
  const runGeneration = generation;
  latest = null;
  lastFixAt = null;
  lastSent = null;
  probeInFlight = false;
  gpsLost = false;

  // Call `watchPosition` directly without gating on `navigator.permissions.query()`:
  // iOS Safari / WebKit can report a stale `'denied'` state even after the user grants permission.
  emitState({ mode: 'foreground', issue: null, hint: null });

  const refreshWakeLock = () => {
    wakeLock?.release();
    void acquireScreenWakeLock().then((handle) => {
      if (generation !== runGeneration) {
        handle.release();
        return;
      }
      wakeLock = handle;
    });
  };
  refreshWakeLock();

  const onPosition = (position: GeolocationPosition, fromStationaryProbe = false) => {
    if (generation !== runGeneration) return;
    const { coords } = position;
    const now = Date.now();
    if (!isValidCoordinate(coords.latitude, coords.longitude)) return;
    // Stationary probes on Firefox Android may return the timestamp of when the device last moved;
    // since the OS answered the probe without error, treat it as confirmation that GPS is alive.
    if (!fromStationaryProbe && !isFreshFix(position.timestamp, now)) return;

    const coarse = isCoarseAccuracy(coords.accuracy);
    emitState({
      mode: 'foreground',
      issue: coarse ? 'approximate' : null,
      hint: coarse ? recoveryHintForIssue('approximate', 'driver', env) : null,
    });

    const report = toPositionReport(coords);
    const speed =
      typeof coords.speed === 'number' && Number.isFinite(coords.speed) && coords.speed >= 0 ? coords.speed : null;
    const filtered = gpsFilter.push({
      lat: report.lat,
      lng: report.lng,
      heading: report.heading,
      accuracy: Number.isFinite(coords.accuracy) ? coords.accuracy : null,
      speed,
      at: now,
    });
    if (filtered.action === 'reject-spike') return;

    lastFixAt = now;
    gpsLost = false;
    touchLocalDriverFixAt(now);

    if (filtered.action === 'hold-stationary') {
      if (!latest) latest = coords;
      maybeSendHttpFallback(runGeneration);
      return;
    }

    latest = coords;
    publishLocalDriverPosition({
      lat: filtered.fix.lat,
      lng: filtered.fix.lng,
      heading: filtered.fix.heading,
      accuracy: filtered.fix.accuracy,
      speed: filtered.fix.speed ?? null,
    });
    maybeSendHttpFallback(runGeneration);
  };

  let fellBack = false;
  const onPermissionDenied = () => {
    if (watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    publishLocalDriverPosition(null);
    const issue: LocationIssue = env.inAppBrowser ? 'in-app-browser' : 'denied';
    emitState({ mode: 'denied', issue, hint: recoveryHintForIssue(issue, 'driver', env) });
  };

  const startWatch = (highAccuracy: boolean) => {
    if (generation !== runGeneration) return;
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = navigator.geolocation.watchPosition(
      (pos) => onPosition(pos, false),
      (error) => {
        if (generation !== runGeneration) return;
        if (error.code === error.PERMISSION_DENIED) {
          onPermissionDenied();
          return;
        }
        if (highAccuracy && !fellBack) {
          fellBack = true;
          startWatch(false);
        }
      },
      highAccuracy ? HIGH_ACCURACY_OPTIONS : LOW_ACCURACY_OPTIONS,
    );
  };

  const probeGps = () => {
    if (generation !== runGeneration || probeInFlight) return;
    probeInFlight = true;
    const runProbe = (highAccuracy: boolean) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          probeInFlight = false;
          onPosition(pos, true);
        },
        (error) => {
          if (generation !== runGeneration) {
            probeInFlight = false;
            return;
          }
          if (error.code === error.PERMISSION_DENIED) {
            probeInFlight = false;
            onPermissionDenied();
            return;
          }
          if (highAccuracy) {
            runProbe(false);
            return;
          }
          probeInFlight = false;
          gpsLost = true;
          touchLocalDriverFixAt(null);
          emitState({
            mode: 'foreground',
            issue: 'signal-lost',
            hint: recoveryHintForIssue('signal-lost', 'driver', env),
          });
        },
        highAccuracy
          ? { enableHighAccuracy: true, maximumAge: 5_000, timeout: 12_000 }
          : { enableHighAccuracy: false, maximumAge: 15_000, timeout: 8_000 },
      );
    };
    runProbe(!fellBack);
  };

  // Single watch avoids double permission prompts and race conditions on iOS Safari / PWAs.
  startWatch(true);

  // Monitors GPS freshness (probing when stationary so quiet watchers don't false-alarm)
  // and sends HTTP fallback heartbeats when `/ws/location` is down.
  heartbeat = setInterval(() => {
    if (generation !== runGeneration) return;
    const now = Date.now();
    if (lastFixAt !== null && now - lastFixAt >= GPS_PROBE_AFTER_MS) {
      probeGps();
    }
    maybeSendHttpFallback(runGeneration);
  }, HEARTBEAT_MS / 2);

  // Browsers pause or zombie `watchPosition` in the background/BFCache and drop Screen Wake Lock.
  // Restart the watch (upgrading back to high accuracy) and re-acquire Wake Lock on return.
  const handleResume = () => {
    if (generation !== runGeneration) return;
    lastSent = null;
    fellBack = false;
    if (trackingState.mode === 'denied') {
      emitState({ mode: 'foreground', issue: null, hint: null });
    }
    refreshWakeLock();
    startWatch(true);
  };

  onVisible = () => {
    if (document.visibilityState === 'visible') handleResume();
  };
  onPageShow = (event) => {
    if (event.persisted) handleResume();
  };
  unobservePermission = observeGeolocationPermission((state) => {
    if (state !== 'denied') handleResume();
  });
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onPageShow);

  return 'foreground';
}

export async function stopDriverTracking(): Promise<void> {
  generation += 1;
  clearRuntimeResources();
  gpsFilter.reset();
  latest = null;
  lastFixAt = null;
  lastSent = null;
  probeInFlight = false;
  gpsLost = false;
  publishLocalDriverPosition(null);
  emitState({ mode: null, issue: null, hint: null });
}

async function sendPosition(coords: GeolocationCoordinates, sentDuring: number): Promise<void> {
  const stopIfStillCurrent = () => (generation === sentDuring ? stopDriverTracking() : undefined);
  const token = await readStoredToken().catch(() => null);
  if (!token) return stopIfStillCurrent();
  try {
    await authenticatedApi(token).reportLocation(toPositionReport(coords));
  } catch (error) {
    if (error instanceof ApiError && shouldStopTracking(error.status)) await stopIfStillCurrent();
    // A report that did not get through (no signal, timeout) is retried with the next fix instead of waiting for the heartbeat.
    else if (generation === sentDuring) lastSent = null;
  }
}
