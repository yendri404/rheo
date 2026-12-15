import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createRoadCandidateCache,
  extractRoadCandidates,
  searchRadiusPixels,
  snapToNearestRoad,
  type GeoJsonFeatureLike,
} from './road-snap.ts';

const BASE_LAT = 10.5061;
const BASE_LNG = -66.9146;

function offsetPoint(eastMeters: number, northMeters: number): [number, number] {
  const lat = BASE_LAT + northMeters / 111_132;
  const lng = BASE_LNG + eastMeters / (111_320 * Math.cos((BASE_LAT * Math.PI) / 180));
  return [lng, lat];
}

function makeRoad(
  roadClass: string,
  coords: [number, number][],
  props: Record<string, unknown> = {},
): GeoJsonFeatureLike {
  return {
    geometry: { type: 'LineString', coordinates: coords },
    properties: { class: roadClass, ...props },
  };
}

describe('extractRoadCandidates', () => {
  it('filters out footpaths, rails, and transit while mapping street aliases to minor', () => {
    const candidates = extractRoadCandidates([
      makeRoad('primary', [offsetPoint(-100, 0), offsetPoint(100, 0)], { name: 'Av. Principal', oneway: 1 }),
      makeRoad('street', [offsetPoint(0, -100), offsetPoint(0, 100)], { name: 'Calle 1' }),
      makeRoad('street_limited', [offsetPoint(10, -100), offsetPoint(10, 100)]),
      makeRoad('path', [offsetPoint(-50, 10), offsetPoint(50, 10)]),
      makeRoad('pedestrian', [offsetPoint(-50, 20), offsetPoint(50, 20)]),
      makeRoad('track', [offsetPoint(-50, 30), offsetPoint(50, 30)]),
      makeRoad('rail', [offsetPoint(-50, 40), offsetPoint(50, 40)]),
      makeRoad('transit', [offsetPoint(-50, 50), offsetPoint(50, 50)]),
    ]);

    assert.equal(candidates.length, 3);
    assert.equal(candidates[0]!.roadClass, 'primary');
    assert.equal(candidates[0]!.oneway, 1);
    assert.equal(candidates[0]!.name, 'Av. Principal');
    assert.equal(candidates[1]!.roadClass, 'minor');
    assert.equal(candidates[2]!.roadClass, 'minor');
  });

  it('unpacks MultiLineString features into individual candidates', () => {
    const candidates = extractRoadCandidates([
      {
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [offsetPoint(-100, 0), offsetPoint(0, 0)],
            [offsetPoint(0, 0), offsetPoint(100, 0)],
          ],
        },
        properties: { class: 'secondary', name: 'Av. Secundaria' },
      },
    ]);
    assert.equal(candidates.length, 2);
    assert.equal(candidates[0]!.roadClass, 'secondary');
    assert.equal(candidates[1]!.roadClass, 'secondary');
  });
});

describe('snapToNearestRoad', () => {
  it('snaps to the closest drivable street without prioritizing road classes, even under weak GPS', () => {
    const candidates = extractRoadCandidates([
      // Primary avenue running east-west at y = 0 m
      makeRoad('primary', [offsetPoint(-200, 0), offsetPoint(200, 0)], { name: 'Av. Libertador' }),
      // Minor side street running east-west at y = 20 m
      makeRoad('minor', [offsetPoint(-200, 20), offsetPoint(200, 20)], { name: 'Calle Paralela' }),
      // Service street running east-west at y = 40 m
      makeRoad('service', [offsetPoint(-200, 40), offsetPoint(200, 40)], { name: 'Calle de Servicio' }),
    ]);

    // At y = 12 m (12 m from primary, 8 m from minor), closer minor street wins regardless of class or accuracy
    const [lng1, lat1] = offsetPoint(0, 12);
    const snappedMinor = snapToNearestRoad(candidates, { lat: lat1, lng: lng1 }, { accuracy: 45 });
    assert.ok(snappedMinor !== null);
    assert.equal(snappedMinor.roadClass, 'minor');
    assert.equal(snappedMinor.name, 'Calle Paralela');

    // At y = 34 m (6 m from service, 14 m from minor), closer service street wins
    const [lng2, lat2] = offsetPoint(0, 34);
    const snappedService = snapToNearestRoad(candidates, { lat: lat2, lng: lng2 }, { accuracy: 45 });
    assert.ok(snappedService !== null);
    assert.equal(snappedService.roadClass, 'service');
    assert.equal(snappedService.name, 'Calle de Servicio');
  });

  it('does not penalize ramps or tunnels over further surface roads', () => {
    const candidates = extractRoadCandidates([
      makeRoad('primary', [offsetPoint(-200, 0), offsetPoint(200, 0)], { name: 'Av. Superficie' }),
      makeRoad('primary', [offsetPoint(-200, 12), offsetPoint(200, 12)], {
        name: 'Enlace',
        ramp: 1,
        brunnel: 'tunnel',
      }),
    ]);

    // At y = 8 m (4 m from ramp/tunnel vs 8 m from surface), closer ramp/tunnel wins
    const [lng, lat] = offsetPoint(0, 8);
    const snapped = snapToNearestRoad(candidates, { lat, lng });
    assert.ok(snapped !== null);
    assert.equal(snapped.name, 'Enlace');
  });

  it('switches cleanly onto a residential street once the driver turns well onto it', () => {
    const candidates = extractRoadCandidates([
      makeRoad('primary', [offsetPoint(-200, 0), offsetPoint(200, 0)], { name: 'Av. Libertador' }),
      makeRoad('minor', [offsetPoint(0, 0), offsetPoint(0, 100)], { name: 'Calle Residencial' }),
    ]);

    // Driver is 35 m north on the north-south minor street heading north (0°)
    const [lng, lat] = offsetPoint(3, 35);
    const snapped = snapToNearestRoad(candidates, { lat, lng }, { travelHeading: 0 });
    assert.ok(snapped !== null);
    assert.equal(snapped.roadClass, 'minor');
    assert.equal(snapped.name, 'Calle Residencial');
  });

  it('prefers the matching one-way carriageway on divided avenues', () => {
    const candidates = extractRoadCandidates([
      // Westbound carriageway (270°) at y = +10 m
      makeRoad('primary', [offsetPoint(200, 10), offsetPoint(-200, 10)], {
        name: 'Av. Este-Oeste',
        oneway: 1,
      }),
      // Eastbound carriageway (90°) at y = -10 m
      makeRoad('primary', [offsetPoint(-200, -10), offsetPoint(200, -10)], {
        name: 'Av. Este-Oeste',
        oneway: 1,
      }),
    ]);

    // GPS is right in the median (y = 0 m) while driving east (90°)
    const [lng, lat] = offsetPoint(0, 0);
    const eastbound = snapToNearestRoad(candidates, { lat, lng }, { travelHeading: 90 });
    assert.ok(eastbound !== null);
    assert.ok(Math.abs(eastbound.roadBearing - 90) < 2, `expected ~90°, got ${eastbound.roadBearing}`);
    assert.ok(eastbound.position.lat < BASE_LAT, 'should snap to southern eastbound lane');
  });

  it('applies continuity hysteresis across vector tile splits and class transitions without ping-ponging', () => {
    const candidates = extractRoadCandidates([
      // Split road segments changing class across a tile/intersection boundary at x = 0 (unnamed)
      makeRoad('tertiary', [offsetPoint(-200, 0), offsetPoint(0, 0)]),
      makeRoad('minor', [offsetPoint(0, 0), offsetPoint(200, 0)]),
      // Cross street at x = 20 m
      makeRoad('primary', [offsetPoint(20, -100), offsetPoint(20, 100)], { name: 'Av. Transversal' }),
    ]);

    const [lng1, lat1] = offsetPoint(-10, 2);
    const prev = snapToNearestRoad(candidates, { lat: lat1, lng: lng1 }, { travelHeading: 90 });
    assert.ok(prev !== null);
    assert.equal(prev.roadClass, 'tertiary');

    // At x = 19 m, y = 4 m (closer to cross street x=20 at 1 m vs y=0 at 4 m), geometric continuity keeps the straight road
    const [lng2, lat2] = offsetPoint(19, 4);
    const next = snapToNearestRoad(candidates, { lat: lat2, lng: lng2 }, { previous: prev });
    assert.ok(next !== null);
    assert.equal(next.roadClass, 'minor');
  });

  it('snaps service roads using the same distance ceiling as other roads and rejects roads beyond the ceiling', () => {
    const serviceOnly = extractRoadCandidates([
      makeRoad('service', [offsetPoint(-100, 0), offsetPoint(100, 0)], { name: 'Acceso' }),
    ]);

    // 25 m away: service road snaps under the standard 50 m ceiling (no special 20 m cap)
    const [lng25, lat25] = offsetPoint(0, 25);
    const snapped25 = snapToNearestRoad(serviceOnly, { lat: lat25, lng: lng25 });
    assert.ok(snapped25 !== null);
    assert.equal(snapped25.roadClass, 'service');

    const primaryOnly = extractRoadCandidates([
      makeRoad('primary', [offsetPoint(-100, 0), offsetPoint(100, 0)]),
    ]);

    // 58 m away: rejected under sharp GPS (50 m cap), snapped under weak GPS (up to 65 m cap)
    const [lng58, lat58] = offsetPoint(0, 58);
    assert.equal(snapToNearestRoad(primaryOnly, { lat: lat58, lng: lng58 }, { accuracy: 10 }), null);
    assert.ok(snapToNearestRoad(primaryOnly, { lat: lat58, lng: lng58 }, { accuracy: 55 }) !== null);

    // 80 m away: never snaps even under weak GPS
    const [lng80, lat80] = offsetPoint(0, 80);
    assert.equal(snapToNearestRoad(primaryOnly, { lat: lat80, lng: lng80 }, { accuracy: 200 }), null);
  });
});

describe('createRoadCandidateCache & searchRadiusPixels', () => {
  it('deduplicates candidates, evicts distant roads, and bounds cache size', () => {
    const cache = createRoadCandidateCache(2, 500);
    const near1 = extractRoadCandidates([makeRoad('primary', [offsetPoint(0, 0), offsetPoint(50, 0)], { name: 'R1' })]);
    const near2 = extractRoadCandidates([makeRoad('primary', [offsetPoint(0, 20), offsetPoint(50, 20)], { name: 'R2' })]);
    const near3 = extractRoadCandidates([makeRoad('primary', [offsetPoint(0, 40), offsetPoint(50, 40)], { name: 'R3' })]);
    const far = extractRoadCandidates([makeRoad('primary', [offsetPoint(1_000, 0), offsetPoint(1_050, 0)], { name: 'Far' })]);

    const anchor = { lat: BASE_LAT, lng: BASE_LNG };
    cache.add([...near1, ...near1, ...far], anchor);
    assert.equal(cache.values().length, 1);

    cache.add([...near2, ...near3], anchor);
    assert.equal(cache.values().length, 2);
    assert.deepEqual(
      cache.values().map((c) => c.name),
      ['R2', 'R3'],
    );
  });

  it('clamps search radius in pixels across zoom levels', () => {
    const z18 = searchRadiusPixels(BASE_LAT, 18);
    const z10 = searchRadiusPixels(BASE_LAT, 10);
    const z22 = searchRadiusPixels(BASE_LAT, 22);
    assert.ok(z18 >= 32 && z18 <= 320);
    assert.equal(z10, 32);
    assert.equal(z22, 320);
  });
});
