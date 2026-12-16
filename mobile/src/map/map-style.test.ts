import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CANDY_MAP_PALETTE,
  CANDY_MAP_STYLE_JSON,
  createCandyMapStyle,
  createWebMapStyle,
  resolveWebMapTheme,
} from './candy-map-style.ts';
import {
  createRheoMapStyle,
  OPENFREEMAP_GLYPHS_URL,
  OPENFREEMAP_TILEJSON_URL,
  RHEO_MAP_PALETTE,
  RHEO_MAP_STYLE_JSON,
} from './map-style.ts';
import { DRIVABLE_ROAD_LAYER_IDS, OPENMAPTILES_SOURCE_ID } from './road-snap.ts';

describe('createRheoMapStyle', () => {
  it('produces a valid MapLibre Style v8 specification with zero validation errors', () => {
    const style = createRheoMapStyle();
    const errors = validateStyleMin(style as never);
    assert.deepEqual(
      errors.map((e) => e.message),
      [],
    );
    assert.equal(style.version, 8);
    assert.equal(style.name, 'Rheo Flat');
    assert.equal(style.glyphs, OPENFREEMAP_GLYPHS_URL);
    assert.deepEqual(style.sources[OPENMAPTILES_SOURCE_ID], {
      type: 'vector',
      url: OPENFREEMAP_TILEJSON_URL,
    });
  });

  it('keeps the map strictly flat 2D with zero fill-extrusion layers and unique layer IDs', () => {
    const style = createRheoMapStyle();
    const ids = style.layers.map((layer) => layer.id);
    assert.equal(new Set(ids).size, ids.length, 'Layer IDs must be unique');
    assert.equal(
      style.layers.some((layer) => layer.type === 'fill-extrusion'),
      false,
      'Rheo map style must not include 3D fill-extrusion layers',
    );
  });

  it('includes every drivable road layer ID expected by road-snap.ts', () => {
    const style = createRheoMapStyle();
    const byId = new Map(style.layers.map((layer) => [layer.id, layer]));
    for (const id of DRIVABLE_ROAD_LAYER_IDS) {
      const layer = byId.get(id);
      assert.ok(layer, `Missing drivable road layer "${id}"`);
      assert.equal(layer.type, 'line');
      assert.equal(layer.source, OPENMAPTILES_SOURCE_ID);
      assert.equal(layer['source-layer'], 'transportation');
    }
  });

  it('returns fresh style instances and matches the pre-serialized JSON string', () => {
    const first = createRheoMapStyle();
    const second = createRheoMapStyle();
    assert.notEqual(first, second);
    assert.notEqual(first.layers, second.layers);
    assert.deepEqual(JSON.parse(RHEO_MAP_STYLE_JSON), first);
    assert.equal(RHEO_MAP_PALETTE.textPrimary, '#22393A');
  });
});

describe('createCandyMapStyle & createWebMapStyle', () => {
  it('produces a valid MapLibre Style v8 specification with all drivable road layers', () => {
    const style = createCandyMapStyle();
    const errors = validateStyleMin(style as never);
    assert.deepEqual(
      errors.map((e) => e.message),
      [],
    );
    assert.equal(style.name, 'Rheo Piruleta Caramelo Remix');
    assert.deepEqual(JSON.parse(CANDY_MAP_STYLE_JSON), style);
    assert.notEqual(CANDY_MAP_PALETTE.land, RHEO_MAP_PALETTE.land);

    const ids = new Set(style.layers.map((layer) => layer.id));
    for (const id of DRIVABLE_ROAD_LAYER_IDS) {
      assert.ok(ids.has(id), `Candy style missing drivable road layer "${id}"`);
    }
  });

  it('defaults to Rheo Flat and switches to Candy Remix only when EXPO_PUBLIC_MAP_THEME requests it', () => {
    assert.equal(resolveWebMapTheme(undefined), 'default');
    assert.equal(resolveWebMapTheme(''), 'default');
    assert.equal(resolveWebMapTheme('default'), 'default');
    assert.equal(resolveWebMapTheme('candy'), 'candy');
    assert.equal(resolveWebMapTheme('  PIRULETA  '), 'candy');
    assert.equal(resolveWebMapTheme('caramelo'), 'candy');

    assert.equal(createWebMapStyle(undefined).name, 'Rheo Flat');
    assert.equal(createWebMapStyle('rheo').name, 'Rheo Flat');
    assert.equal(createWebMapStyle('candy').name, 'Rheo Piruleta Caramelo Remix');
  });
});
