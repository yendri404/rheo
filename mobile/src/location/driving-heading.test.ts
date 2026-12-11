import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDrivingHeadingTracker, MOVING_HOLD_MS } from './driving-heading.ts';

const T0 = 1_800_000_000_000;
const BASE_LAT = 10.5061;
const BASE_LNG = -66.9146;

function moveNorthEast(meters: number, bearingDeg = 45): { lat: number; lng: number } {
  const rad = (bearingDeg * Math.PI) / 180;
  const dNorth = meters * Math.cos(rad);
  const dEast = meters * Math.sin(rad);
  return {
    lat: BASE_LAT + dNorth / 111_132,
    lng: BASE_LNG + dEast / (111_320 * Math.cos((BASE_LAT * Math.PI) / 180)),
  };
}

describe('createDrivingHeadingTracker', () => {
  it('uses raw compass when parked before any movement with alignToRoute=true, and movementHeading when false', () => {
    const tracker = createDrivingHeadingTracker();
    tracker.onPosition({ lat: BASE_LAT, lng: BASE_LNG }, T0);

    const aligned = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: null,
      alignToRoute: true,
      rawCompass: 140,
      movementHeading: 10,
      nowMs: T0,
    });
    assert.equal(aligned.heading, 140);
    assert.equal(aligned.isDrivingAligned, false);

    const free = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: null,
      alignToRoute: false,
      rawCompass: 140,
      movementHeading: 10,
      nowMs: T0,
    });
    assert.equal(free.heading, 10);
    assert.equal(free.isDrivingAligned, false);
  });

  it('aligns strictly to streetRoadHeading while driving with a +40° distorted car compass and learns -40° bias', () => {
    const tracker = createDrivingHeadingTracker();
    // Drive northeast (45°) in two 12 m steps while the car's magnetometer reads +40° skewed (85°)
    tracker.onPosition(moveNorthEast(0, 45), T0);
    tracker.onPosition(moveNorthEast(12, 45), T0 + 1_500);
    tracker.onPosition(moveNorthEast(24, 45), T0 + 3_000);

    const resolved = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: 45,
      alignToRoute: true,
      rawCompass: 85, // +40° distorted car compass
      movementHeading: 0,
      nowMs: T0 + 3_000,
    });

    assert.equal(resolved.heading, 45);
    assert.equal(resolved.isDrivingAligned, true);
    assert.ok(resolved.calibratedCompass !== null && Math.abs(resolved.calibratedCompass - 45) < 0.5);

    // Calling resolve repeatedly on 60fps animation frames at the same fix does not corrupt calibration
    const again = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: 45,
      alignToRoute: true,
      rawCompass: 85,
      movementHeading: 0,
      nowMs: T0 + 3_100,
    });
    assert.equal(again.heading, 45);
  });

  it('aligns strictly to True-North GPS course when moving off-street with distorted compass', () => {
    const tracker = createDrivingHeadingTracker();
    tracker.onPosition({ lat: BASE_LAT, lng: BASE_LNG, heading: 315, speed: 12 }, T0);

    const resolved = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: null,
      alignToRoute: true,
      rawCompass: 355, // +40° magnetic error
      movementHeading: 0,
      nowMs: T0 + 500,
    });

    assert.equal(resolved.heading, 315);
    assert.equal(resolved.isDrivingAligned, true);
    assert.equal(resolved.travelHeading, 315);
  });

  it('keeps pointing straight down the road at a long red light and tracks phone rotation relative to calibrated bias', () => {
    const tracker = createDrivingHeadingTracker();
    tracker.onPosition({ lat: BASE_LAT, lng: BASE_LNG, heading: 45, speed: 10 }, T0);
    tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: 45,
      alignToRoute: true,
      rawCompass: 85, // +40° distorted car compass
      movementHeading: 45,
      nowMs: T0,
    });

    // Stopped at a red light past MOVING_HOLD_MS: calibrated compass stays at 45° instead of 85°
    const atRedLight = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: 45,
      alignToRoute: true,
      rawCompass: 85,
      movementHeading: 45,
      nowMs: T0 + MOVING_HOLD_MS + 5_000,
    });
    assert.equal(atRedLight.isDrivingAligned, false);
    assert.ok(Math.abs(atRedLight.heading - 45) < 0.5, `expected ~45°, got ${atRedLight.heading}`);

    // Rotating the phone +90° inside the car while stopped rotates the calibrated output +90° (45° -> 135°)
    const rotated = tracker.resolve({
      routeRoadHeading: null,
      streetRoadHeading: 45,
      alignToRoute: true,
      rawCompass: 175,
      movementHeading: 45,
      nowMs: T0 + MOVING_HOLD_MS + 6_000,
    });
    assert.ok(Math.abs(rotated.heading - 135) < 0.5, `expected ~135°, got ${rotated.heading}`);
  });

  it('gives active routeRoadHeading highest priority over street and compass headings', () => {
    const tracker = createDrivingHeadingTracker();
    tracker.onPosition({ lat: BASE_LAT, lng: BASE_LNG, heading: 90, speed: 8 }, T0);

    const resolved = tracker.resolve({
      routeRoadHeading: 120,
      streetRoadHeading: 90,
      alignToRoute: true,
      rawCompass: 160,
      movementHeading: 90,
      nowMs: T0,
    });

    assert.equal(resolved.heading, 120);
    assert.equal(resolved.isDrivingAligned, true);
  });
});
