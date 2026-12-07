import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bearingDegrees,
  headingFromDeviceOrientation,
  normalizeHeading,
  shortestAngleDelta,
  shouldEmitHeading,
  smoothHeading,
} from './heading.ts';

describe('normalizeHeading', () => {
  it('wraps negative and >= 360 angles into [0, 360)', () => {
    assert.equal(normalizeHeading(0), 0);
    assert.equal(normalizeHeading(360), 0);
    assert.equal(normalizeHeading(-10), 350);
    assert.equal(normalizeHeading(450), 90);
  });
});

describe('shortestAngleDelta', () => {
  it('takes the short arc across 0/360 north', () => {
    assert.equal(shortestAngleDelta(350, 10), 20);
    assert.equal(shortestAngleDelta(10, 350), -20);
    assert.equal(shortestAngleDelta(0, 180), 180);
  });
});

describe('smoothHeading', () => {
  it('returns the first reading immediately and interpolates across north without wrapping backwards', () => {
    assert.equal(smoothHeading(null, 45), 45);
    assert.equal(smoothHeading(355, 5, 0.5), 0);
  });
});

describe('shouldEmitHeading', () => {
  it('suppresses tiny sensor jitter and emits meaningful turns', () => {
    assert.equal(shouldEmitHeading(null, 12), true);
    assert.equal(shouldEmitHeading(100, 101.5, 3), false);
    assert.equal(shouldEmitHeading(359, 3, 3), true);
  });
});

describe('bearingDegrees', () => {
  it('computes cardinal bearings and ignores tiny jitter', () => {
    const origin = { lat: 10.5, lng: -66.9 };
    assert.equal(bearingDegrees(origin, origin), null);
    const north = bearingDegrees(origin, { lat: 10.501, lng: -66.9 });
    assert.ok(north !== null && Math.abs(north - 0) < 0.5);
    const east = bearingDegrees(origin, { lat: 10.5, lng: -66.899 });
    assert.ok(east !== null && Math.abs(east - 90) < 0.5);
  });
});

describe('headingFromDeviceOrientation', () => {
  it('uses webkitCompassHeading on iOS Safari', () => {
    assert.equal(headingFromDeviceOrientation({ alpha: null, webkitCompassHeading: 123 }), 123);
  });

  it('converts absolute alpha on Android Chrome', () => {
    assert.equal(headingFromDeviceOrientation({ alpha: 90, absolute: true }, 0), 270);
    assert.equal(headingFromDeviceOrientation({ alpha: 90, absolute: false }, 0), null);
  });
});
