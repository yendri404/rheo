import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AUTO_PICKUP_METERS,
  distanceMeters,
  FAR_METERS,
  formatDistance,
  INITIAL_PROXIMITY,
  MAX_AUTO_PICKUP_ACCURACY_METERS,
  NEAR_METERS,
  nearestPassenger,
  nextProximity,
  passengersToAutoConfirm,
} from './proximity.ts';

const caracas = { lat: 10.5061, lng: -66.9146 };
/** A point `meters` north of `from` (1 degree of latitude is ~111.32 km). */
const north = (from: { lat: number; lng: number }, meters: number) => ({ lat: from.lat + meters / 111_320, lng: from.lng });

describe('distanceMeters', () => {
  it('is zero for the same point', () => {
    assert.equal(distanceMeters(caracas, caracas), 0);
  });

  it('measures short distances within a meter', () => {
    assert.ok(Math.abs(distanceMeters(caracas, north(caracas, 200)) - 200) < 1);
    assert.ok(Math.abs(distanceMeters(caracas, north(caracas, 1000)) - 1000) < 2);
  });

  it('is symmetric', () => {
    const other = { lat: 10.49, lng: -66.88 };
    assert.equal(distanceMeters(caracas, other), distanceMeters(other, caracas));
  });
});

describe('nextProximity', () => {
  it('becomes near and asks to notify when the driver gets within 200 m', () => {
    const result = nextProximity(INITIAL_PROXIMITY, NEAR_METERS - 1);
    assert.deepEqual(result, { state: { near: true, notified: true }, notify: true });
  });

  it('stays far beyond 200 m', () => {
    assert.deepEqual(nextProximity(INITIAL_PROXIMITY, NEAR_METERS + 1), { state: INITIAL_PROXIMITY, notify: false });
  });

  it('notifies only once per trip, even if the driver leaves and comes back', () => {
    let state = INITIAL_PROXIMITY;
    const notifications: boolean[] = [];
    for (const distance of [500, 150, 400, 120, 600, 90]) {
      const result = nextProximity(state, distance);
      state = result.state;
      notifications.push(result.notify);
    }
    assert.deepEqual(notifications, [false, true, false, false, false, false]);
  });

  it('uses a margin so GPS jitter around 200 m does not make the border flicker', () => {
    let state = nextProximity(INITIAL_PROXIMITY, 190).state;
    for (const distance of [205, 215, 230, FAR_METERS]) {
      state = nextProximity(state, distance).state;
      assert.equal(state.near, true, `still near at ${distance} m`);
    }
    state = nextProximity(state, FAR_METERS + 1).state;
    assert.equal(state.near, false);
  });

  it('treats an unknown distance as far without notifying', () => {
    const near = nextProximity(INITIAL_PROXIMITY, 100).state;
    assert.deepEqual(nextProximity(near, null), { state: { near: false, notified: true }, notify: false });
  });
});

describe('passengersToAutoConfirm', () => {
  it('picks unconfirmed passengers within 10 m and skips confirmed, far, unknown, or in-flight ones', () => {
    assert.equal(AUTO_PICKUP_METERS, 10);
    const passengers = [
      { userId: 'near-1', confirmed: false },
      { userId: 'near-confirmed', confirmed: true },
      { userId: 'near-inflight', confirmed: false },
      { userId: 'far', confirmed: false },
      { userId: 'unknown', confirmed: false },
    ];
    const locations = {
      'near-1': north(caracas, AUTO_PICKUP_METERS - 1),
      'near-confirmed': north(caracas, 1),
      'near-inflight': north(caracas, 2),
      far: north(caracas, AUTO_PICKUP_METERS + 5),
    };
    const inFlight = new Set(['near-inflight']);
    assert.deepEqual(passengersToAutoConfirm(caracas, passengers, locations, inFlight), ['near-1']);
  });

  it('skips auto-confirm when driver or passenger accuracy is too coarse (e.g. Approximate Location)', () => {
    const passengers = [
      { userId: 'precise', confirmed: false },
      { userId: 'coarse', confirmed: false },
    ];
    const locations = {
      precise: { ...caracas, accuracy: 10 },
      coarse: { ...caracas, accuracy: MAX_AUTO_PICKUP_ACCURACY_METERS + 50 },
    };
    assert.deepEqual(passengersToAutoConfirm({ ...caracas, accuracy: 8 }, passengers, locations, new Set()), ['precise']);
    assert.deepEqual(
      passengersToAutoConfirm({ ...caracas, accuracy: 500 }, passengers, locations, new Set()),
      [],
    );
  });

  it('returns nothing when driver position is unknown', () => {
    assert.deepEqual(
      passengersToAutoConfirm(null, [{ userId: 'a', confirmed: false }], { a: caracas }, new Set()),
      [],
    );
  });
});

describe('nearestPassenger', () => {
  it('returns the closest passenger and its distance', () => {
    const p1 = { userId: 'far', ...north(caracas, 450) };
    const p2 = { userId: 'near', ...north(caracas, 80) };
    const p3 = { userId: 'mid', ...north(caracas, 200) };
    const result = nearestPassenger(caracas, [p1, p2, p3]);
    assert.ok(result !== null);
    assert.equal(result.passenger.userId, 'near');
    assert.ok(Math.abs(result.distanceMeters - 80) < 1);
  });

  it('returns null when driver or passengers are missing', () => {
    assert.equal(nearestPassenger(null, [caracas]), null);
    assert.equal(nearestPassenger(caracas, []), null);
  });
});

describe('formatDistance', () => {
  it('formats meters under 1 km and kilometers above', () => {
    assert.equal(formatDistance(84.6), '85 m');
    assert.equal(formatDistance(1460), '1.5 km');
  });
});
