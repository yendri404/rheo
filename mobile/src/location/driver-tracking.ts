import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { loadApiUrl } from '../api/api-url';
import { ApiError, authenticatedApi } from '../api/client';
import { readStoredToken } from '../session/stored-session';
import { colors } from '../ui/theme';
import { publishLocalDriverPosition } from './driver-position-store';
import { createGpsFixFilter } from './gps-filter';
import {
  GPS_INTERVAL_MS,
  isValidCoordinate,
  shouldReport,
  shouldStopTracking,
  toPositionReport,
  type SentReport,
} from './position-report';
import type { LocationIssue } from './web-geolocation';

/**
 * The driver's live GPS (native). Runs only while a trip is open and keeps running with the phone
 * locked or the app in the background (Android shows a persistent notification, iOS the blue pill).
 * Positions go over HTTP because the OS suspends WebSockets in the background. The web build uses
 * driver-tracking.web.ts.
 *
 * Battery and data: the OS delivers a fix every GPS_INTERVAL_MS, moving or not, and `shouldReport`
 * sends it about every 5 s while moving and every 10 s while parked. The parked heartbeat matters:
 * with no reports at all, passengers saw "location outdated" at every long traffic light. Tracking
 * stops itself as soon as the server says the trip is over (409), even if the app was killed
 * before the driver finished the trip.
 */

/** `background`: shared even with the phone locked. `foreground`: only while the app is open. */
export type TrackingMode = 'background' | 'foreground' | 'denied';
export type TrackingState = { mode: TrackingMode | null; issue: LocationIssue; hint: string | null };

type StateListener = (state: TrackingState) => void;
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

const TASK_NAME = 'driver-location';
/**
 * No distance filter: a filter makes the OS stay silent while the vehicle is stopped. iOS has no
 * time interval (it reports continuously without a filter), so there the pacing is all in `shouldReport`.
 */
const GPS_OPTIONS = {
  accuracy: Location.Accuracy.High, // Balanced can be ~100 m off: too coarse for the 200 m alert.
  timeInterval: GPS_INTERVAL_MS,
  ...(Platform.OS === 'android' ? { distanceInterval: 0 } : {}),
} as const;

type TaskData = { locations: Location.LocationObject[] };

// Must run at startup (imported from the root layout): the OS can relaunch the app headless just
// to deliver locations, and the task has to be defined by then.
TaskManager.defineTask<TaskData>(TASK_NAME, async ({ data, error }) => {
  const latest = data?.locations.at(-1);
  if (error || !latest) return;
  await sendPosition(latest.coords);
});

let foregroundWatch: Location.LocationSubscription | null = null;
// Start and stop are async; chaining them keeps a quick start/stop/start in order.
let queue: Promise<unknown> = Promise.resolve();
// The last position sent, which decides whether the next GPS fix is worth sending.
let lastSent: SentReport | null = null;
// Bumped on every start: a 409 for a report sent during the previous trip must not stop the new one.
let generation = 0;
const gpsFilter = createGpsFixFilter();

function serial<T>(step: () => Promise<T>): Promise<T> {
  const run = queue.then(step, step);
  queue = run.catch(() => {});
  return run;
}

async function sendPosition(coords: Location.LocationObjectCoords): Promise<void> {
  if (!isValidCoordinate(coords.latitude, coords.longitude)) return;
  const now = Date.now();
  const report = toPositionReport(coords);
  const speed =
    typeof coords.speed === 'number' && Number.isFinite(coords.speed) && coords.speed >= 0 ? coords.speed : null;
  const filtered = gpsFilter.push({
    lat: report.lat,
    lng: report.lng,
    heading: report.heading,
    accuracy: typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) ? coords.accuracy : null,
    speed,
    at: now,
  });
  if (filtered.action === 'reject-spike') return;

  const cleanReport = { lat: filtered.fix.lat, lng: filtered.fix.lng, heading: filtered.fix.heading };
  const next = { lat: cleanReport.lat, lng: cleanReport.lng };
  if (filtered.action === 'accept') {
    publishLocalDriverPosition({
      ...cleanReport,
      accuracy: filtered.fix.accuracy,
      speed: filtered.fix.speed ?? null,
    });
  }
  if (!shouldReport(lastSent, next, now)) return;
  lastSent = { ...next, at: now };
  const sentDuring = generation;
  const stopIfStillCurrent = () => (generation === sentDuring ? stopDriverTracking() : undefined);

  const token = await readStoredToken().catch(() => null);
  if (!token) {
    await stopIfStillCurrent(); // Signed out while the task was running.
    return;
  }
  try {
    // The OS can run this task without the app on screen, so nothing else has applied a test API address yet.
    await loadApiUrl();
    await authenticatedApi(token).reportLocation(cleanReport);
  } catch (error) {
    if (error instanceof ApiError && shouldStopTracking(error.status)) await stopIfStillCurrent();
    // A report that did not get through (no signal, timeout) is retried with the next fix instead of waiting for the heartbeat.
    else lastSent = null;
  }
}

export function startDriverTracking(): Promise<TrackingMode> {
  return serial(async () => {
    generation += 1;
    lastSent = null; // A new trip reports its first fix immediately.
    gpsFilter.reset();
    const foreground = await Location.requestForegroundPermissionsAsync();
    if (!foreground.granted) {
      emitState({ mode: 'denied', issue: 'denied', hint: null });
      return 'denied';
    }

    const background = await Location.requestBackgroundPermissionsAsync().catch(() => ({ granted: false }));
    if (background.granted) {
      if (!(await Location.hasStartedLocationUpdatesAsync(TASK_NAME))) {
        await Location.startLocationUpdatesAsync(TASK_NAME, {
          ...GPS_OPTIONS,
          activityType: Location.ActivityType.AutomotiveNavigation,
          // iOS auto-pause may never resume after a long stop in traffic.
          pausesUpdatesAutomatically: false,
          showsBackgroundLocationIndicator: true,
          foregroundService: {
            notificationTitle: 'Ruta en curso',
            notificationBody: 'Compartiendo tu ubicación con los pasajeros.',
            notificationColor: colors.primary,
          },
        });
      }
      emitState({ mode: 'background', issue: null, hint: null });
      return 'background';
    }

    // "Always" was refused: still share while the app is open.
    if (!foregroundWatch) {
      foregroundWatch = await Location.watchPositionAsync(GPS_OPTIONS, ({ coords }) => void sendPosition(coords));
    }
    emitState({ mode: 'foreground', issue: null, hint: null });
    return 'foreground';
  });
}

export function stopDriverTracking(): Promise<void> {
  return serial(async () => {
    gpsFilter.reset();
    publishLocalDriverPosition(null);
    emitState({ mode: null, issue: null, hint: null });
    foregroundWatch?.remove();
    foregroundWatch = null;
    if (await Location.hasStartedLocationUpdatesAsync(TASK_NAME).catch(() => false)) {
      await Location.stopLocationUpdatesAsync(TASK_NAME);
    }
  });
}
