import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bearingDegrees,
  dampHeading,
  headingFromDeviceOrientation,
  headingFromQuaternion,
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

describe('smoothHeading & dampHeading', () => {
  it('returns the first reading immediately and interpolates across north without wrapping backwards', () => {
    assert.equal(smoothHeading(null, 45), 45);
    assert.equal(smoothHeading(355, 5, 0.5), 0);
  });

  it('damps smoothly across north and caps slew rate against magnetic spikes', () => {
    assert.equal(dampHeading(null, 90, 16), 90);
    const step = dampHeading(350, 10, 280, 280, 360);
    // After 1 time constant, moved ~63.2% of +20° = ~12.6° -> ~2.6°
    assert.ok(step > 1 && step < 4);
    // A sudden 180° magnetic spike over 100 ms is capped at 9° when maxDegPerSec = 90
    const spiked = dampHeading(0, 180, 100, 100, 90);
    assert.ok(spiked <= 9.01);
  });
});

describe('shouldEmitHeading', () => {
  it('suppresses tiny sensor jitter and emits meaningful turns', () => {
    assert.equal(shouldEmitHeading(null, 12), true);
    assert.equal(shouldEmitHeading(100, 101.5, 4), false);
    assert.equal(shouldEmitHeading(359, 4, 4), true);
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

  it('rejects non-absolute gyro-only readings', () => {
    assert.equal(headingFromDeviceOrientation({ alpha: 90, beta: 45, gamma: 0, absolute: false }, 0), null);
  });

  it('computes consistent tilt-compensated heading flat, handheld, and upright', () => {
    // Facing East (alpha = 270) at beta = 0° (flat), 45° (handheld), 75° (tilted), 90° (vertical)
    for (const beta of [0, 45, 75, 90]) {
      const h = headingFromDeviceOrientation({ alpha: 270, beta, gamma: 0, absolute: true }, 0);
      assert.ok(h !== null && Math.abs(h - 90) < 0.5, `expected ~90 at beta=${beta}, got ${h}`);
    }
    // Facing South (alpha = 180) at beta = 60°
    const south = headingFromDeviceOrientation({ alpha: 180, beta: 60, gamma: 0, absolute: true }, 0);
    assert.ok(south !== null && Math.abs(south - 180) < 0.5);
  });
});

describe('headingFromQuaternion', () => {
  it('extracts cardinal headings from an ENU quaternion', () => {
    const north = headingFromQuaternion([0, 0, 0, 1], 0);
    assert.ok(north !== null && Math.abs(north - 0) < 0.5);
    // -90° around Z = facing East
    const s = Math.SQRT1_2;
    const east = headingFromQuaternion([0, 0, -s, s], 0);
    assert.ok(east !== null && Math.abs(east - 90) < 0.5);
  });

  it('keeps upright mounted phones immune to sideways steering-wheel roll', () => {
    const rad = Math.PI / 180;
    const mul = (
      a: readonly [number, number, number, number],
      b: readonly [number, number, number, number],
    ): [number, number, number, number] => [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
    // Upright facing North (rotX 90°), rolled sideways 20° and 30° around device Z
    const qx: [number, number, number, number] = [Math.sin(45 * rad), 0, 0, Math.cos(45 * rad)];
    for (const rollDeg of [20, -25, 30]) {
      const qz: [number, number, number, number] = [0, 0, Math.sin((rollDeg / 2) * rad), Math.cos((rollDeg / 2) * rad)];
      const h = headingFromQuaternion(mul(qx, qz), 0);
      assert.ok(h !== null && (h < 0.5 || h > 359.5), `expected ~0° at roll=${rollDeg}°, got ${h}`);
    }
  });
});
