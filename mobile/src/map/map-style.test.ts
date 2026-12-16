import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CANDY_MAP_PALETTE, CANDY_MAP_STYLE_JSON, createCandyMapStyle } from './candy-map-style.ts';
import {
  createCyberpunkMapStyle,
  CYBERPUNK_MAP_PALETTE,
  CYBERPUNK_MAP_STYLE_JSON,
} from './cyberpunk-map-style.ts';
import {
  createRheoMapStyle,
  OPENFREEMAP_GLYPHS_URL,
  OPENFREEMAP_TILEJSON_URL,
  RHEO_MAP_PALETTE,
  RHEO_MAP_STYLE_JSON,
} from './map-style.ts';
import { createPirateMapStyle, PIRATE_MAP_PALETTE, PIRATE_MAP_STYLE_JSON } from './pirate-map-style.ts';
import { DRIVABLE_ROAD_LAYER_IDS, OPENMAPTILES_SOURCE_ID } from './road-snap.ts';
import { createWebMapStyle, resolveWebMapTheme } from './web-map-theme.ts';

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

describe('alternate PWA map themes & createWebMapStyle', () => {
  it('validates Candy, Cyberpunk, and Pirate themes against MapLibre Style v8 and road-snap layers', () => {
    const themes = [
      {
        style: createCandyMapStyle(),
        json: CANDY_MAP_STYLE_JSON,
        expectedName: 'Rheo Piruleta Caramelo Remix',
        land: CANDY_MAP_PALETTE.land,
      },
      {
        style: createCyberpunkMapStyle(),
        json: CYBERPUNK_MAP_STYLE_JSON,
        expectedName: 'Rheo Cyberpunk Neon',
        land: CYBERPUNK_MAP_PALETTE.land,
      },
      {
        style: createPirateMapStyle(),
        json: PIRATE_MAP_STYLE_JSON,
        expectedName: 'Rheo Mapa Pirata',
        land: PIRATE_MAP_PALETTE.land,
      },
    ];

    for (const { style, json, expectedName, land } of themes) {
      const errors = validateStyleMin(style as never);
      assert.deepEqual(
        errors.map((e) => e.message),
        [],
        `Validation errors in ${expectedName}`,
      );
      assert.equal(style.name, expectedName);
      assert.deepEqual(JSON.parse(json), style);
      assert.notEqual(land, RHEO_MAP_PALETTE.land);
      assert.equal(
        style.layers.some((layer) => layer.type === 'fill-extrusion'),
        false,
      );

      const ids = new Set(style.layers.map((layer) => layer.id));
      for (const id of DRIVABLE_ROAD_LAYER_IDS) {
        assert.ok(ids.has(id), `${expectedName} missing drivable road layer "${id}"`);
      }
    }
  });

  it('defaults to Rheo Flat and switches themes via EXPO_PUBLIC_MAP_THEME', () => {
    assert.equal(resolveWebMapTheme(undefined), 'default');
    assert.equal(resolveWebMapTheme(''), 'default');
    assert.equal(resolveWebMapTheme('default'), 'default');
    assert.equal(resolveWebMapTheme('candy'), 'candy');
    assert.equal(resolveWebMapTheme('  PIRULETA  '), 'candy');
    assert.equal(resolveWebMapTheme('caramelo'), 'candy');
    assert.equal(resolveWebMapTheme('cyberpunk'), 'cyberpunk');
    assert.equal(resolveWebMapTheme('neon'), 'cyberpunk');
    assert.equal(resolveWebMapTheme('pirate'), 'pirate');
    assert.equal(resolveWebMapTheme('pirata'), 'pirate');
    assert.equal(resolveWebMapTheme('tesoro'), 'pirate');

    assert.equal(createWebMapStyle(undefined).name, 'Rheo Flat');
    assert.equal(createWebMapStyle('rheo').name, 'Rheo Flat');
    assert.equal(createWebMapStyle('candy').name, 'Rheo Piruleta Caramelo Remix');
    assert.equal(createWebMapStyle('cyberpunk').name, 'Rheo Cyberpunk Neon');
    assert.equal(createWebMapStyle('pirata').name, 'Rheo Mapa Pirata');
  });

  it('wires valid Comfortaa font-faces into every PWA theme when an HTTP origin is available', () => {
    for (const theme of [undefined, 'candy', 'cyberpunk', 'pirate']) {
      const style = createWebMapStyle(theme, 'https://rheo.example.com/');
      const errors = validateStyleMin(style as never);
      assert.deepEqual(
        errors.map((e) => e.message),
        [],
      );
      const fontFaces = style['font-faces'];
      assert.ok(fontFaces, `Expected font-faces on theme ${String(theme)}`);
      const bold = fontFaces['Noto Sans Bold'];
      assert.ok(Array.isArray(bold) && bold[0]?.url === 'https://rheo.example.com/map-fonts/Comfortaa_700Bold.ttf');
      const regular = fontFaces['Noto Sans Regular'];
      assert.ok(
        Array.isArray(regular) && regular[0]?.url === 'https://rheo.example.com/map-fonts/Comfortaa_400Regular.ttf',
      );
    }
  });
});
