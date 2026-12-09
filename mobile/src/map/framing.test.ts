import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLOSE_UP_ZOOM, DRIVER_ZOOM, fitBoundsCamera, framingFor, framingForMany, navigationPadding, safeViewportPadding } from './framing.ts';

const driver = { lat: 10.5061, lng: -66.9146 };
/** A point `meters` north-east of `from` (1 degree of latitude is ~111.32 km; Caracas is near the equator). */
const away = (meters: number) => ({ lat: driver.lat + meters / 111_320, lng: driver.lng + meters / 111_320 });

describe('framingFor', () => {
  it('centers on the driver when the passenger position is unknown', () => {
    assert.deepEqual(framingFor(driver, null), { center: [driver.lng, driver.lat], zoom: DRIVER_ZOOM });
  });

  it('fits both markers as [west, south, east, north] when they are apart', () => {
    const self = away(500);
    assert.deepEqual(framingFor(driver, self), { bounds: [driver.lng, driver.lat, self.lng, self.lat] });
  });

  it('orders the bounds correctly whichever side the passenger is on', () => {
    const self = { lat: driver.lat - 0.01, lng: driver.lng - 0.01 };
    assert.deepEqual(framingFor(driver, self), { bounds: [self.lng, self.lat, driver.lng, driver.lat] });
  });

  it('does not zoom in past street level when both are a few meters apart', () => {
    const self = away(10);
    assert.deepEqual(framingFor(driver, self), {
      center: [(driver.lng + self.lng) / 2, (driver.lat + self.lat) / 2],
      zoom: CLOSE_UP_ZOOM,
    });
  });
});

describe('framingForMany', () => {
  it('returns null when no positions are known', () => {
    assert.equal(framingForMany(null, []), null);
  });

  it('centers on a single known position', () => {
    assert.deepEqual(framingForMany(driver, []), { center: [driver.lng, driver.lat], zoom: DRIVER_ZOOM });
    const p1 = away(300);
    assert.deepEqual(framingForMany(null, [p1]), { center: [p1.lng, p1.lat], zoom: DRIVER_ZOOM });
  });

  it('fits bounds covering driver and all waiting passengers', () => {
    const p1 = away(500);
    const p2 = { lat: driver.lat - 0.01, lng: driver.lng + 0.005 };
    assert.deepEqual(framingForMany(driver, [p1, p2]), {
      bounds: [driver.lng, p2.lat, p2.lng, p1.lat],
    });
  });

  it('caps zoom at CLOSE_UP_ZOOM when everyone is within close range', () => {
    const p1 = away(10);
    assert.deepEqual(framingForMany(driver, [p1]), {
      center: [(driver.lng + p1.lng) / 2, (driver.lat + p1.lat) / 2],
      zoom: CLOSE_UP_ZOOM,
    });
  });
});

describe('safeViewportPadding', () => {
  it('clears top and bottom UI overlays with marker clearance when focusing a passenger', () => {
    const pad = safeViewportPadding({
      mapWidth: 400,
      mapHeight: 840,
      topOverlayHeight: 160,
      bottomOverlayHeight: 190,
      mode: 'selected',
    });
    assert.equal(pad.top, 204);
    assert.equal(pad.bottom, 210);
    assert.equal(pad.left, 56);
    assert.equal(pad.right, 56);
  });

  it('uses tighter margins for the general overview so the map is not zoomed too far out', () => {
    const allPad = safeViewportPadding({
      mapWidth: 400,
      mapHeight: 840,
      topOverlayHeight: 160,
      bottomOverlayHeight: 190,
      mode: 'all',
    });
    const selectedPad = safeViewportPadding({
      mapWidth: 400,
      mapHeight: 840,
      topOverlayHeight: 160,
      bottomOverlayHeight: 190,
      mode: 'selected',
    });
    assert.ok(allPad.top < selectedPad.top);
    assert.ok(allPad.bottom < selectedPad.bottom);
    assert.ok(allPad.left < selectedPad.left);
  });

  it('clamps padding proportionally on short viewports so the central safe rectangle never collapses', () => {
    const pad = safeViewportPadding({
      mapWidth: 320,
      mapHeight: 420,
      topOverlayHeight: 180,
      bottomOverlayHeight: 200,
    });
    assert.ok(pad.top + pad.bottom <= Math.round(420 * 0.64));
    assert.ok(pad.left + pad.right <= Math.round(320 * 0.5));
    assert.ok(pad.top > 0 && pad.bottom > 0);
  });
});

describe('navigationPadding', () => {
  it('places the driver pointer lower-center above the bottom controls', () => {
    const pad = navigationPadding({ mapHeight: 800, bottomOverlayHeight: 160 });
    const centerY = (800 + pad.top - pad.bottom) / 2;
    assert.equal(pad.bottom, 160);
    assert.equal(centerY, 800 - 160 - 110);
    assert.ok(pad.top + pad.bottom < 800);
  });

  it('never collapses the viewport on short screens', () => {
    const pad = navigationPadding({ mapHeight: 300, bottomOverlayHeight: 180 });
    assert.ok(pad.top + pad.bottom <= 300 - 80);
    assert.ok(pad.top >= 0 && pad.bottom >= 0);
  });
});

describe('fitBoundsCamera', () => {
  it('zooms out proportionally as driver and passenger are further apart', () => {
    const pad = { top: 180, bottom: 190, left: 36, right: 36 };
    const close = fitBoundsCamera({
      bounds: [-66.915, 10.506, -66.912, 10.509],
      width: 390,
      height: 760,
      padding: pad,
    });
    const far = fitBoundsCamera({
      bounds: [-66.925, 10.506, -66.905, 10.526],
      width: 390,
      height: 760,
      padding: pad,
    });
    assert.ok(close.zoom < CLOSE_UP_ZOOM);
    assert.ok(far.zoom < close.zoom);
    assert.ok(far.zoom >= 2);
  });
});
