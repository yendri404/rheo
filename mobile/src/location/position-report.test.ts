import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canSendHeartbeat,
  COARSE_ACCURACY_METERS,
  HEARTBEAT_EXPIRE_MS,
  HEARTBEAT_MS,
  isCoarseAccuracy,
  isFreshFix,
  isValidCoordinate,
  MAX_FIX_AGE_MS,
  MIN_REPORT_INTERVAL_MS,
  shouldReport,
  shouldStopTracking,
  toPositionReport,
} from './position-report.ts';

const coords = (heading: number | null) => ({ latitude: 10.5, longitude: -66.9, heading });

describe('toPositionReport', () => {
  it('keeps a valid heading', () => {
    assert.deepEqual(toPositionReport(coords(90)), { lat: 10.5, lng: -66.9, heading: 90 });
  });

  it('drops the heading when the device does not know it (iOS reports -1)', () => {
    assert.equal(toPositionReport(coords(-1)).heading, null);
    assert.equal(toPositionReport(coords(null)).heading, null);
    assert.equal(toPositionReport(coords(Number.NaN)).heading, null);
  });
});

describe('shouldStopTracking', () => {
  it('stops when there is no trip, no session, or the user is not the driver', () => {
    for (const status of [401, 403, 409]) assert.equal(shouldStopTracking(status), true);
  });

  it('keeps tracking on success and transient failures', () => {
    for (const status of [0, 204, 400, 429, 500, 503]) assert.equal(shouldStopTracking(status), false);
  });
});

describe('shouldReport', () => {
  const T0 = 1_800_000_000_000;
  const here = { lat: 10.5, lng: -66.9 };
  // About 11 m and 2 m north of `here`.
  const moved = { lat: 10.5001, lng: -66.9 };
  const jitter = { lat: 10.500018, lng: -66.9 };
  const last = { ...here, at: T0 };

  it('reports the first position right away', () => {
    assert.equal(shouldReport(null, here, T0), true);
  });

  it('reports a moving driver about every 1.5 seconds, tolerating GPS fixes that arrive a little early', () => {
    assert.equal(shouldReport(last, moved, T0 + 1_400), true);
    assert.equal(shouldReport(last, moved, T0 + MIN_REPORT_INTERVAL_MS), true);
  });

  it('never reports faster than the minimum interval, however far the driver moved', () => {
    assert.equal(shouldReport(last, moved, T0 + MIN_REPORT_INTERVAL_MS - 1), false);
  });

  it('skips a parked driver between heartbeats, ignoring GPS jitter', () => {
    assert.equal(shouldReport(last, here, T0 + 5_000), false);
    assert.equal(shouldReport(last, jitter, T0 + 9_000), false);
  });

  it('still reports a parked driver every heartbeat, so passengers know the position is current', () => {
    assert.equal(shouldReport(last, here, T0 + HEARTBEAT_MS), true);
    assert.equal(shouldReport(last, jitter, T0 + 60_000), true);
  });
});

describe('GPS fix validation & heartbeat expiration', () => {
  const T0 = 1_800_000_000_000;

  it('rejects NaN, out-of-range, and Null Island (0, 0) coordinates', () => {
    assert.equal(isValidCoordinate(10.5, -66.9), true);
    assert.equal(isValidCoordinate(0, 0), false);
    assert.equal(isValidCoordinate(Number.NaN, -66.9), false);
    assert.equal(isValidCoordinate(91, 0), false);
    assert.equal(isValidCoordinate(10, -181), false);
  });

  it('rejects stale OS-cached fixes older than MAX_FIX_AGE_MS and tolerates non-ms clocks', () => {
    assert.equal(isFreshFix(T0 - 5_000, T0), true);
    assert.equal(isFreshFix(T0 - MAX_FIX_AGE_MS, T0), true);
    assert.equal(isFreshFix(T0 - MAX_FIX_AGE_MS - 1, T0), false);
    assert.equal(isFreshFix(undefined, T0), true);
    // Seconds-based or monotonic timestamps (< 1e12) must not be treated as stale epoch ms.
    assert.equal(isFreshFix(1_733_800_000, T0), true);
  });

  it('detects coarse/approximate accuracy above COARSE_ACCURACY_METERS', () => {
    assert.equal(isCoarseAccuracy(12), false);
    assert.equal(isCoarseAccuracy(COARSE_ACCURACY_METERS), false);
    assert.equal(isCoarseAccuracy(COARSE_ACCURACY_METERS + 1), true);
    assert.equal(isCoarseAccuracy(3_000), true);
    assert.equal(isCoarseAccuracy(null), false);
  });

  it('expires parked heartbeats once GPS has been silent past HEARTBEAT_EXPIRE_MS', () => {
    assert.equal(canSendHeartbeat(null, T0), false);
    assert.equal(canSendHeartbeat(T0 - 10_000, T0), true);
    assert.equal(canSendHeartbeat(T0 - HEARTBEAT_EXPIRE_MS, T0), true);
    assert.equal(canSendHeartbeat(T0 - HEARTBEAT_EXPIRE_MS - 1, T0), false);
  });
});
