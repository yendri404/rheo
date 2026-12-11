import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COARSE_RECOVERY_MS,
  createGpsFixFilter,
  type GpsFix,
} from './gps-filter.ts';

const T0 = 1_800_000_000_000;
const BASE_LAT = 10.5061;
const BASE_LNG = -66.9146;

/** Moves north by approximately `meters` at Caracas latitude. */
function northMeters(meters: number, overrides: Partial<GpsFix> = {}): GpsFix {
  return {
    lat: BASE_LAT + meters / 111_132,
    lng: BASE_LNG,
    heading: null,
    accuracy: 12,
    at: T0,
    ...overrides,
  };
}

describe('createGpsFixFilter', () => {
  it('accepts the first fix immediately', () => {
    const filter = createGpsFixFilter();
    const first = northMeters(0, { at: T0 });
    const res = filter.push(first);
    assert.equal(res.action, 'accept');
    if (res.action !== 'reject-spike') {
      assert.deepEqual(res.fix, first);
    }
  });

  it('rejects sudden coarse cell-tower fallback fixes after an accurate fix and recovers after COARSE_RECOVERY_MS', () => {
    const filter = createGpsFixFilter();
    assert.equal(filter.push(northMeters(0, { accuracy: 10, at: T0 })).action, 'accept');

    // Sudden 80 m jump with 250 m accuracy 2 s later -> coarse regression, rejected.
    const coarse = northMeters(80, { accuracy: 250, at: T0 + 2_000 });
    assert.equal(filter.push(coarse).action, 'reject-spike');

    // Once COARSE_RECOVERY_MS has elapsed with no accurate fix, allow recovery.
    const recovered = northMeters(80, { accuracy: 250, at: T0 + COARSE_RECOVERY_MS + 1_000 });
    assert.equal(filter.push(recovered).action, 'accept');
  });

  it('rejects a single impossible-speed teleport spike when the next fix returns near previous', () => {
    const filter = createGpsFixFilter();
    assert.equal(filter.push(northMeters(0, { at: T0 })).action, 'accept');

    // 250 m jump in 1.5 s -> teleport spike.
    assert.equal(filter.push(northMeters(250, { at: T0 + 1_500 })).action, 'reject-spike');

    // Next fix returns 12 m north of the original position -> accepted smoothly.
    const back = filter.push(northMeters(12, { at: T0 + 3_000 }));
    assert.equal(back.action, 'accept');
    if (back.action === 'accept') {
      assert.ok(Math.abs(back.fix.lat - northMeters(12).lat) < 1e-7);
    }
  });

  it('confirms a genuine large jump (e.g. exiting a tunnel) when a second consistent fix arrives', () => {
    const filter = createGpsFixFilter();
    assert.equal(filter.push(northMeters(0, { at: T0 })).action, 'accept');

    // First fix after tunnel exit: 300 m away in 1.5 s -> held as pending spike.
    assert.equal(filter.push(northMeters(300, { at: T0 + 1_500 })).action, 'reject-spike');

    // Second fix 1.5 s later is 315 m north (within 65 m of the pending jump) -> confirmed!
    const confirmed = filter.push(northMeters(315, { at: T0 + 3_000 }));
    assert.equal(confirmed.action, 'accept');
    if (confirmed.action === 'accept') {
      assert.ok(Math.abs(confirmed.fix.lat - northMeters(315).lat) < 1e-7);
    }
  });

  it('holds stationary coordinates against sub-3.5 m jitter while accepting accuracy improvements', () => {
    const filter = createGpsFixFilter();
    const initial = northMeters(0, { accuracy: 40, heading: 90, at: T0 });
    assert.equal(filter.push(initial).action, 'accept');

    // 2 m jitter with similar accuracy -> hold stationary coordinates, keep fresh timestamp.
    const jitter = filter.push(northMeters(2, { accuracy: 38, heading: 95, at: T0 + 2_000 }));
    assert.equal(jitter.action, 'hold-stationary');
    if (jitter.action === 'hold-stationary') {
      assert.equal(jitter.fix.lat, initial.lat);
      assert.equal(jitter.fix.lng, initial.lng);
      assert.equal(jitter.fix.heading, 95);
      assert.equal(jitter.fix.at, T0 + 2_000);
    }

    // 1.5 m offset, but accuracy sharpened from 40 m to 10 m -> accept refined position.
    const refined = filter.push(northMeters(1.5, { accuracy: 10, at: T0 + 4_000 }));
    assert.equal(refined.action, 'accept');
  });

  it('accepts normal city driving and long-interval highway motion', () => {
    const filter = createGpsFixFilter();
    assert.equal(filter.push(northMeters(0, { at: T0 })).action, 'accept');

    // 30 m in 1.5 s (~72 km/h) -> accepted.
    assert.equal(filter.push(northMeters(30, { at: T0 + 1_500 })).action, 'accept');

    // 2 km after 2 minutes (~60 km/h average) -> accepted immediately.
    assert.equal(filter.push(northMeters(2_030, { at: T0 + 121_500 })).action, 'accept');
  });
});
