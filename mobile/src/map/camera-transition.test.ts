import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createCameraTransition,
  cubicEase,
  predictGlidePosition,
  stepCameraTransition,
  zoomCompensatedCenterFactor,
  type CameraPose,
} from './camera-transition.ts';

const ZERO_PADDING = { top: 0, bottom: 0, left: 0, right: 0 };

describe('cubicEase & zoomCompensatedCenterFactor', () => {
  it('maps boundaries cleanly and increases monotonically', () => {
    assert.equal(cubicEase(-0.5), 0);
    assert.equal(cubicEase(0), 0);
    assert.equal(cubicEase(1), 1);
    assert.equal(cubicEase(1.5), 1);

    let prev = 0;
    for (let i = 1; i <= 20; i += 1) {
      const next = cubicEase(i / 20);
      assert.ok(next > prev, `expected cubicEase(${i / 20}) > ${prev}`);
      prev = next;
    }
  });

  it('pans ahead when zooming in and delays pan when zooming out (matching MapLibre easeTo)', () => {
    const zoomInMid = zoomCompensatedCenterFactor(14, 18.2, 0.5);
    const zoomOutMid = zoomCompensatedCenterFactor(18.2, 14, 0.5);
    const sameZoomMid = zoomCompensatedCenterFactor(16, 16, 0.5);

    assert.ok(zoomInMid > 0.5 && zoomInMid < 1, `zoom-in center factor should lead (${zoomInMid})`);
    assert.ok(zoomOutMid > 0 && zoomOutMid < 0.5, `zoom-out center factor should trail (${zoomOutMid})`);
    assert.equal(sameZoomMid, 0.5);
  });
});

describe('stepCameraTransition', () => {
  it('tracks a moving driver during zoom-in and lands on the live final position with zero gap', () => {
    const start: CameraPose = {
      center: { lat: 10.5, lng: -66.92 },
      zoom: 14,
      bearing: 0,
      padding: { top: 60, bottom: 160, left: 36, right: 36 },
    };
    const driverAtStart = { lat: 10.502, lng: -66.915 };
    const driverAtEnd = { lat: 10.5035, lng: -66.9135 };
    const navPadding = { top: 340, bottom: 200, left: 0, right: 0 };

    const makeTarget = (t: number): CameraPose => ({
      center: {
        lat: driverAtStart.lat + (driverAtEnd.lat - driverAtStart.lat) * t,
        lng: driverAtStart.lng + (driverAtEnd.lng - driverAtStart.lng) * t,
      },
      zoom: 18.2,
      bearing: 90,
      padding: navPadding,
    });

    const state = createCameraTransition(start, makeTarget(0), 1000, 650);

    const frame0 = stepCameraTransition(state, makeTarget(0), 1000);
    assert.equal(frame0.done, false);
    assert.ok(Math.abs(frame0.pose.center.lat - start.center.lat) < 1e-9);
    assert.equal(frame0.pose.zoom, 14);

    // Mid-way through the 650 ms zoom-in, camera is smoothly advancing toward the live driver.
    const frameMid = stepCameraTransition(state, makeTarget(0.5), 1325);
    assert.equal(frameMid.done, false);
    assert.ok(frameMid.pose.zoom > 14 && frameMid.pose.zoom < 18.2);
    assert.ok(frameMid.pose.center.lat > start.center.lat && frameMid.pose.center.lat < driverAtEnd.lat);

    // At completion, camera lands EXACTLY on the driver's new position — zero teleportation.
    const frameEnd = stepCameraTransition(state, makeTarget(1), 1650);
    assert.equal(frameEnd.done, true);
    assert.equal(frameEnd.pose.center.lat, driverAtEnd.lat);
    assert.equal(frameEnd.pose.center.lng, driverAtEnd.lng);
    assert.equal(frameEnd.pose.zoom, 18.2);
    assert.equal(frameEnd.pose.bearing, 90);
    assert.deepEqual(frameEnd.pose.padding, navPadding);
  });

  it('keeps bearing rotation continuous across 0/360 and ±180 boundaries while target heading turns', () => {
    const start: CameraPose = {
      center: { lat: 10.5, lng: -66.91 },
      zoom: 15,
      bearing: 0,
      padding: ZERO_PADDING,
    };
    const poseAt = (bearing: number): CameraPose => ({
      center: { lat: 10.5, lng: -66.91 },
      zoom: 18.2,
      bearing,
      padding: ZERO_PADDING,
    });

    // Target starts at 175° (clockwise from 0°) and gradually turns past 180° to 190°.
    // Unwrapping must keep turning clockwise rather than flipping to -170° mid-zoom.
    const state = createCameraTransition(start, poseAt(175), 0, 650);
    const f1 = stepCameraTransition(state, poseAt(178), 200);
    const f2 = stepCameraTransition(state, poseAt(184), 400);
    const f3 = stepCameraTransition(state, poseAt(190), 650);

    assert.ok(f1.pose.bearing > 0 && f1.pose.bearing < 180);
    assert.ok(f2.pose.bearing > f1.pose.bearing && f2.pose.bearing < 190);
    assert.equal(f3.done, true);
    assert.equal(f3.pose.bearing, 190);
  });
});

describe('predictGlidePosition', () => {
  it('predicts the exact marker coordinate at a future timestamp along a linear glide', () => {
    const glide = {
      from: { lat: 10.5, lng: -66.92 },
      target: { lat: 10.51, lng: -66.91 },
      startedAt: 1000,
      durationMs: 1000,
    };

    const at500 = predictGlidePosition(glide, 1500, null);
    assert.ok(at500 !== null);
    assert.ok(Math.abs(at500.lat - 10.505) < 1e-9);
    assert.ok(Math.abs(at500.lng - -66.915) < 1e-9);

    // Clamps cleanly at glide target once timestamp passes glide end.
    const pastEnd = predictGlidePosition(glide, 2400, null);
    assert.deepEqual(pastEnd, glide.target);

    // Falls back cleanly when stationary (no active glide).
    const fallback = { lat: 10.501, lng: -66.919 };
    assert.deepEqual(predictGlidePosition(null, 1500, fallback), fallback);
  });
});
