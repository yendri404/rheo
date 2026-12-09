import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatDuration,
  routeBearingAtPosition,
  shouldRefreshRoute,
  snapPositionToRoute,
  trimRouteToDriver,
  type LastRouteSnapshot,
} from './driving-route.ts';

const ORIGIN = { lat: 10.5061, lng: -66.9146 };
const DEST = { userId: 'u1', lat: 10.512, lng: -66.908 };

const SNAPSHOT: LastRouteSnapshot = {
  targetUserId: 'u1',
  origin: ORIGIN,
  destination: { lat: DEST.lat, lng: DEST.lng },
  coordinates: [
    [-66.9146, 10.5061],
    [-66.9113, 10.509],
    [-66.908, 10.512],
  ],
  fetchedAtMs: 10_000,
};

describe('shouldRefreshRoute', () => {
  it('fetches when there is no previous route or when the target passenger changes', () => {
    assert.equal(shouldRefreshRoute(null, ORIGIN, DEST, 10_000), true);
    assert.equal(shouldRefreshRoute(SNAPSHOT, ORIGIN, { ...DEST, userId: 'u2' }, 12_000), true);
  });

  it('skips refreshing for normal 5s GPS ticks close to the route', () => {
    // ~15 m away, 5 s later
    assert.equal(shouldRefreshRoute(SNAPSHOT, { lat: 10.5062, lng: -66.9145 }, DEST, 15_000), false);
  });

  it('refreshes when the driver goes off-route after the cooldown', () => {
    // ~110 m off the polyline
    const offRoute = { lat: 10.5071, lng: -66.9146 };
    assert.equal(shouldRefreshRoute(SNAPSHOT, offRoute, DEST, 15_000), false); // within 15 s cooldown
    assert.equal(shouldRefreshRoute(SNAPSHOT, offRoute, DEST, 26_000), true);
  });

  it('refreshes periodically after moving >=150 m and >=45 s', () => {
    // On-route point ~350 m further along
    const alongRoute = { lat: 10.509, lng: -66.9113 };
    assert.equal(shouldRefreshRoute(SNAPSHOT, alongRoute, DEST, 40_000), false); // only 30 s elapsed
    assert.equal(shouldRefreshRoute(SNAPSHOT, alongRoute, DEST, 56_000), true);
  });

  it('refreshes when the target passenger moves >=50 m', () => {
    assert.equal(shouldRefreshRoute(SNAPSHOT, ORIGIN, { ...DEST, lat: DEST.lat + 0.001 }, 12_000), true);
  });
});

describe('formatDuration', () => {
  it('formats seconds into Spanish minutes and hours', () => {
    assert.equal(formatDuration(20), '1 min');
    assert.equal(formatDuration(240), '4 min');
    assert.equal(formatDuration(3600), '1 h');
    assert.equal(formatDuration(4320), '1 h 12 min');
  });
});

describe('trimRouteToDriver', () => {
  it('drops passed segments behind the driver and scales remaining distance and ETA', () => {
    const route = {
      distanceMeters: 1000,
      durationSeconds: 120,
      coordinates: [
        [-66.9146, 10.5061],
        [-66.91, 10.5061],
        [-66.9054, 10.5061],
      ] as [number, number][],
    };
    // Driver is halfway along the route (right at the middle vertex)
    const trimmed = trimRouteToDriver(route, { lat: 10.5061, lng: -66.91 });
    assert.equal(trimmed.coordinates[0]![0], -66.91);
    assert.equal(trimmed.coordinates[0]![1], 10.5061);
    assert.equal(trimmed.coordinates.length, 2);
    assert.ok(trimmed.distanceMeters > 450 && trimmed.distanceMeters < 550);
    assert.ok(trimmed.durationSeconds >= 50 && trimmed.durationSeconds <= 70);
  });
});

describe('routeBearingAtPosition', () => {
  const lRoute = {
    distanceMeters: 600,
    durationSeconds: 60,
    coordinates: [
      [-66.9146, 10.5061],
      [-66.9116, 10.5061], // east (~328 m)
      [-66.9116, 10.5091], // north (~334 m)
    ] as [number, number][],
  };

  it('returns the road bearing along the current segment (east ~90°, then north ~0°)', () => {
    const eastBearing = routeBearingAtPosition(lRoute, { lat: 10.5061, lng: -66.9135 });
    assert.ok(eastBearing !== null && Math.abs(eastBearing - 90) < 1, `expected ~90, got ${eastBearing}`);

    const northBearing = routeBearingAtPosition(lRoute, { lat: 10.5075, lng: -66.9116 });
    assert.ok(
      northBearing !== null && (northBearing < 1 || northBearing > 359),
      `expected ~0, got ${northBearing}`,
    );
  });

  it('returns null when there is no route or the driver is too far off-route', () => {
    assert.equal(routeBearingAtPosition(null, { lat: 10.5061, lng: -66.9135 }), null);
    // ~110 m north of the eastbound segment -> off-route
    assert.equal(routeBearingAtPosition(lRoute, { lat: 10.5071, lng: -66.9135 }), null);
  });

  it('keeps the final segment direction when the driver reaches the route end', () => {
    const endBearing = routeBearingAtPosition(lRoute, { lat: 10.5091, lng: -66.9116 });
    assert.ok(
      endBearing !== null && (endBearing < 1 || endBearing > 359),
      `expected ~0 at route end, got ${endBearing}`,
    );
  });
});

describe('snapPositionToRoute', () => {
  const eastRoute = {
    distanceMeters: 330,
    durationSeconds: 30,
    coordinates: [
      [-66.9146, 10.5061],
      [-66.9116, 10.5061],
    ] as [number, number][],
  };

  it('snaps a slightly drifted GPS fix onto the road segment', () => {
    // ~11 m north of the eastbound road
    const drifted = { lat: 10.5062, lng: -66.9135 };
    const snapped = snapPositionToRoute(eastRoute, drifted);
    assert.ok(snapped !== null);
    assert.ok(Math.abs(snapped.lat - 10.5061) < 1e-6);
    assert.ok(Math.abs(snapped.lng - -66.9135) < 1e-6);
  });

  it('returns null when there is no route or the driver is too far off-route', () => {
    assert.equal(snapPositionToRoute(null, { lat: 10.5061, lng: -66.9135 }), null);
    // ~55 m north of the road (> 30 m snap threshold)
    assert.equal(snapPositionToRoute(eastRoute, { lat: 10.5066, lng: -66.9135 }), null);
  });
});
