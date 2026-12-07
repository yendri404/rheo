import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLOSE_UP_ZOOM, DRIVER_ZOOM, framingFor, framingForMany, safeViewportPadding } from './framing.ts';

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
  it('clears top and bottom UI overlays with marker clearance on a typical phone screen', () => {
    const pad = safeViewportPadding({
      mapWidth: 400,
      mapHeight: 840,
      topOverlayHeight: 160,
      bottomOverlayHeight: 190,
    });
    assert.equal(pad.top, 232);
    assert.equal(pad.bottom, 226);
    assert.equal(pad.left, 88);
    assert.equal(pad.right, 88);
  });

  it('clamps padding proportionally on short viewports so the central safe rectangle never collapses', () => {
    const pad = safeViewportPadding({
      mapWidth: 320,
      mapHeight: 420,
      topOverlayHeight: 180,
      bottomOverlayHeight: 200,
    });
    assert.ok(pad.top + pad.bottom <= Math.round(420 * 0.72));
    assert.ok(pad.left + pad.right <= Math.round(320 * 0.64));
    assert.ok(pad.top > 0 && pad.bottom > 0);
  });
});
