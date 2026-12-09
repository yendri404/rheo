import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { markerScaleForZoom, singlePointGeoJson } from './map-markers.ts';

describe('markerScaleForZoom', () => {
  it('shrinks icons when zoomed out for long routes and floors cleanly at zoom <= 10', () => {
    assert.equal(markerScaleForZoom(8), 0.86);
    assert.equal(markerScaleForZoom(10), 0.86);
    assert.ok(markerScaleForZoom(12) > markerScaleForZoom(10));
    assert.ok(markerScaleForZoom(14) > markerScaleForZoom(12));
  });

  it('caps icon size at 1.22 at and above street-level zoom (15+)', () => {
    assert.equal(markerScaleForZoom(15), 1.22);
    assert.equal(markerScaleForZoom(17), 1.22);
    assert.equal(markerScaleForZoom(20), 1.22);
  });
});

describe('singlePointGeoJson', () => {
  it('returns an empty collection when no point is present', () => {
    assert.deepEqual(singlePointGeoJson(null, { heading: 0 }), {
      type: 'FeatureCollection',
      features: [],
    });
  });

  it('wraps a point in GeoJSON [lng, lat] order with properties', () => {
    const fc = singlePointGeoJson({ lat: 10.5, lng: -66.9 }, { heading: 90, hasHeading: true });
    assert.equal(fc.features.length, 1);
    assert.deepEqual(fc.features[0]?.geometry.coordinates, [-66.9, 10.5]);
    assert.deepEqual(fc.features[0]?.properties, { heading: 90, hasHeading: true });
  });
});
