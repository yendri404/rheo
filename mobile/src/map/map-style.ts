import type {
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  FontFacesSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';

/**
 * Custom flat 2D MapLibre Style Specification crafted from scratch for Rheo.
 *
 * Palette & visual hierarchy are derived directly from the Penpot reference UI (`Main UI.svg`),
 * the navigation markers (`mobile/assets/driver.svg`, `mobile/assets/passenger.svg`), and
 * `mobile/src/ui/theme.ts`:
 *   - Ice-sage canvas (`#EAF0F1` -> `#E5EDEE` land) so maps blend seamlessly into Rheo sheets.
 *   - Muted sage-mint greens derived from `colors.primary` (`#2D8665`) for parks & mountains.
 *   - Cool slate-teal water & highways derived from `colors.disabled` (`#A7BCBE`) and
 *     `colors.disabledText` (`#477678`).
 *   - Crisp white surface streets with subtle slate-teal casings so the active emerald route
 *     (`#2D8665` / `#4DB38E`), dark teal driver (`#22393A`), and amber passenger markers
 *     (`#FFC105`) stand out with effortless contrast.
 *   - Strictly flat 2D (zero `fill-extrusion` layers) and zero noisy OSM POI icons.
 *   - Preserves every exact layer ID in `DRIVABLE_ROAD_LAYER_IDS` (`road-snap.ts`) so client-side
 *     street snapping works identically on web and native with zero API keys.
 *
 * Kept free of React / React Native runtime imports so it runs directly under `node --test`.
 */

export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const OPENFREEMAP_GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

/**
 * Unicode ranges covered by `@expo-google-fonts/comfortaa` (Latin, Latin-Ext, Greek, Cyrillic,
 * Vietnamese, punctuation, arrows, currency). Any character outside these ranges automatically
 * falls back to OpenFreeMap's `glyphs` PBFs.
 */
export const COMFORTAA_UNICODE_RANGES = [
  'U+0000-02BA',
  'U+02BB-02FF',
  'U+0300-03FF',
  'U+0400-052F',
  'U+1E00-1EFF',
  'U+2000-206F',
  'U+20A0-20CF',
  'U+2100-214F',
] as const;

/**
 * Builds a MapLibre `font-faces` declaration that maps the style's font stacks to Rheo's own
 * Comfortaa TTF files served from `/map-fonts/` (copied by `scripts/sync-maplibre-worker.mjs`).
 * Also upgrades passenger pill labels (`Noto Sans Bold`) on the web map automatically.
 */
export function createComfortaaFontFaces(origin: string): FontFacesSpecification {
  const base = origin.replace(/\/+$/, '');
  const regular = `${base}/map-fonts/Comfortaa_400Regular.ttf`;
  const bold = `${base}/map-fonts/Comfortaa_700Bold.ttf`;
  const ranges = [...COMFORTAA_UNICODE_RANGES];
  return {
    'Noto Sans Regular': [{ url: regular, 'unicode-range': ranges }],
    'Noto Sans Bold': [{ url: bold, 'unicode-range': ranges }],
    'Noto Sans Italic': [{ url: regular, 'unicode-range': ranges }],
  };
}

const OPENMAPTILES_SOURCE = 'openmaptiles';

const FONT_REGULAR = ['Noto Sans Regular'];
const FONT_BOLD = ['Noto Sans Bold'];
const FONT_ITALIC = ['Noto Sans Italic'];

const LABEL_LOCAL: ExpressionSpecification = [
  'coalesce',
  ['get', 'name'],
  ['get', 'name:es'],
  ['get', 'name:latin'],
];

const LABEL_SPANISH: ExpressionSpecification = [
  'coalesce',
  ['get', 'name:es'],
  ['get', 'name'],
  ['get', 'name:latin'],
];

export const RHEO_MAP_PALETTE = {
  // Ground & landuse (calm flat blocks from v1, anchored on Main UI.svg `#EAF0F1`)
  land: '#E4ECEE',
  residential: '#DFE9EB',
  industrial: '#DAE5E7',
  campus: '#D4E6E3',
  hospital: '#E2E7E8',
  sand: '#E6E4D4',

  // Nature & parks (lively flat sage-mint derived from `#2D8665`, not pale)
  park: '#B1DBCA',
  parkOutline: '#8FC7B0',
  grass: '#A6D5C1',
  wood: '#9BCFB8',
  cemetery: '#BCD9CE',
  wetland: '#A2CFCB',

  // Water (crisp flat slate-teal derived from `#A7BCBE` / `#477678`)
  water: '#85BDC8',
  waterStroke: '#65A1AD',
  waterTunnel: '#A6CED6',

  // Flat 2D buildings (subtle architectural blocks, never loud)
  buildingFill: '#D4E1E3',
  buildingOutline: '#C4D5D8',

  // Aeroways
  aerodrome: '#DCE6E8',
  runway: '#C5D5D9',

  // Monochromatic Rheo road progression (same clean family, stepping up gently in saturation):
  // - Local streets: pure white
  // - Secondary/tertiary avenues: white with a gentle mint-sage tint
  // - Primary/trunk avenues: one step richer in the same mint-sage tone
  // - Motorways: deeper slate-teal derived from `#A7BCBE` / `#477678`
  path: '#C2D3D6',
  pedestrianArea: '#EDF3F4',
  serviceFill: '#F4F8F8',
  serviceCasing: '#CDDCE0',
  minorFill: '#FFFFFF',
  minorCasing: '#C1D3D6',
  secondaryFill: '#EDF7F4',
  secondaryCasing: '#A4C2C2',
  primaryFill: '#D5EDE6',
  primaryCasing: '#7BA8A2',
  linkFill: '#E0F1EC',
  linkCasing: '#90B6B2',
  motorwayFill: '#9BC0C5',
  motorwayCasing: '#5E868C',
  motorwayLinkFill: '#B2CFD3',
  motorwayLinkCasing: '#71979D',
  tunnelFill: '#EBF2F3',
  tunnelSecondaryFill: '#E5F0ED',
  tunnelPrimaryFill: '#D4E6E1',
  tunnelMotorwayFill: '#B3CCD0',
  tunnelCasing: '#9AB3B8',
  bridgeCasing: '#6C8E94',
  rail: '#93AEB3',
  onewayArrow: '#3F6C6E',

  // Boundaries
  boundaryCountry: '#76959A',
  boundaryState: '#A4BCC0',

  // Typography (anchored on `#22393A`, `#477678`, `#2D8665`)
  textPrimary: '#22393A',
  textSecondary: '#3E6A6C',
  textMuted: '#517B7D',
  textPark: '#22694E',
  textWater: '#2F626B',
  haloLight: '#FFFFFF',
  haloLand: '#EAF0F1',
  haloWater: '#BEDCE2',
} as const;

export type RheoMapPalette = { readonly [K in keyof typeof RHEO_MAP_PALETTE]: string };

const NOT_BRUNNEL: ExpressionSpecification = [
  'match',
  ['get', 'brunnel'],
  ['bridge', 'tunnel'],
  false,
  true,
];

const IS_LINE: ExpressionSpecification = [
  'match',
  ['geometry-type'],
  ['LineString', 'MultiLineString'],
  true,
  false,
];

const IS_POLYGON: ExpressionSpecification = [
  'match',
  ['geometry-type'],
  ['Polygon', 'MultiPolygon'],
  true,
  false,
];

const IS_BRIDGE: ExpressionSpecification = ['==', ['get', 'brunnel'], 'bridge'];
const IS_TUNNEL: ExpressionSpecification = ['==', ['get', 'brunnel'], 'tunnel'];

const FILTER_SERVICE_TRACK_CLASSES: ExpressionSpecification = [
  'match',
  ['get', 'class'],
  ['service', 'track'],
  true,
  false,
];

const FILTER_LINK_CLASSES: ExpressionSpecification = [
  'all',
  ['==', ['get', 'ramp'], 1],
  ['match', ['get', 'class'], ['motorway', 'path', 'pedestrian', 'service', 'track'], false, true],
];

const FILTER_BRIDGE_LINK: ExpressionSpecification = [
  'all',
  IS_BRIDGE,
  [
    'any',
    ['==', ['get', 'class'], 'link'],
    FILTER_LINK_CLASSES,
  ],
];

const FILTER_MINOR_CLASSES: ExpressionSpecification = ['==', ['get', 'class'], 'minor'];

const FILTER_SECONDARY_TERTIARY_CLASSES: ExpressionSpecification = [
  'match',
  ['get', 'class'],
  ['secondary', 'tertiary'],
  true,
  false,
];

const FILTER_TRUNK_PRIMARY_CLASSES: ExpressionSpecification = [
  'match',
  ['get', 'class'],
  ['primary', 'trunk'],
  true,
  false,
];

const FILTER_MOTORWAY_MAIN: ExpressionSpecification = [
  'all',
  ['==', ['get', 'class'], 'motorway'],
  ['!=', ['get', 'ramp'], 1],
];

const FILTER_MOTORWAY_LINK: ExpressionSpecification = [
  'all',
  ['==', ['get', 'class'], 'motorway'],
  ['==', ['get', 'ramp'], 1],
];

function expWidth(base: number, stops: ReadonlyArray<readonly [number, number]>): ExpressionSpecification {
  const args: unknown[] = ['interpolate', ['exponential', base], ['zoom']];
  for (const [z, w] of stops) {
    args.push(z, w);
  }
  return args as ExpressionSpecification;
}

function linearStops(stops: ReadonlyArray<readonly [number, number]>): ExpressionSpecification {
  const args: unknown[] = ['interpolate', ['linear'], ['zoom']];
  for (const [z, v] of stops) {
    args.push(z, v);
  }
  return args as ExpressionSpecification;
}

const WIDTHS = {
  serviceFill: expWidth(1.5, [
    [13, 0.7],
    [15, 2.2],
    [18, 8],
  ]),
  serviceCasing: expWidth(1.5, [
    [13, 1.4],
    [15, 3.6],
    [18, 10],
  ]),
  minorFill: expWidth(1.55, [
    [12, 0.9],
    [14, 2.6],
    [16, 6.4],
    [18, 13.5],
  ]),
  minorCasing: expWidth(1.55, [
    [12, 1.7],
    [14, 4.1],
    [16, 8.4],
    [18, 16],
  ]),
  linkFill: expWidth(1.5, [
    [13, 1.1],
    [15, 3.2],
    [18, 10],
  ]),
  linkCasing: expWidth(1.5, [
    [13, 2.1],
    [15, 4.8],
    [18, 12.4],
  ]),
  secondaryFill: expWidth(1.55, [
    [10, 0.9],
    [13, 2.6],
    [15, 6.2],
    [18, 17],
  ]),
  secondaryCasing: expWidth(1.55, [
    [10, 1.8],
    [13, 4.2],
    [15, 8.4],
    [18, 20],
  ]),
  primaryFill: expWidth(1.55, [
    [8, 0.8],
    [11, 2],
    [14, 5.2],
    [16, 11],
    [18, 22],
  ]),
  primaryCasing: expWidth(1.55, [
    [8, 1.6],
    [11, 3.4],
    [14, 7.2],
    [16, 13.8],
    [18, 25.5],
  ]),
  motorwayLinkFill: expWidth(1.5, [
    [12, 1.3],
    [15, 4],
    [18, 12],
  ]),
  motorwayLinkCasing: expWidth(1.5, [
    [12, 2.5],
    [15, 6],
    [18, 14.8],
  ]),
  motorwayFill: expWidth(1.55, [
    [6, 0.8],
    [10, 2.4],
    [13, 5.4],
    [16, 13],
    [18, 26],
  ]),
  motorwayCasing: expWidth(1.55, [
    [6, 1.6],
    [10, 4],
    [13, 7.6],
    [16, 16.2],
    [18, 30],
  ]),
} as const;

function roadLineLayer(
  id: string,
  filter: ExpressionSpecification,
  color: string,
  width: DataDrivenPropertyValueSpecification<number>,
  options?: {
    minzoom?: number;
    opacity?: number | ExpressionSpecification;
    cap?: 'butt' | 'round' | 'square';
    dasharray?: number[];
  },
): LayerSpecification {
  const paint: Record<string, unknown> = {
    'line-color': color,
    'line-width': width,
  };
  if (options?.opacity !== undefined) paint['line-opacity'] = options.opacity;
  if (options?.dasharray) paint['line-dasharray'] = options.dasharray;
  return {
    id,
    type: 'line',
    source: OPENMAPTILES_SOURCE,
    'source-layer': 'transportation',
    ...(options?.minzoom !== undefined ? { minzoom: options.minzoom } : {}),
    filter,
    layout: {
      'line-cap': options?.cap ?? 'round',
      'line-join': 'round',
    },
    paint: paint as never,
  };
}

export type MapStyleOptions = {
  /** Uses italic glyphs for street/place labels (great for vintage/pirate cartography). */
  italicLabels?: boolean;
  /** Coastline/water border stroke width (defaults to 0.8). */
  waterOutlineWidth?: number;
  /** Minimum zoom where water borders appear (defaults to 10). */
  waterOutlineMinzoom?: number;
  /** Opacity of water border strokes (defaults to 0.65). */
  waterOutlineOpacity?: number;
  /** Optional MapLibre GL JS `font-faces` overrides (e.g. Comfortaa TTFs on web). */
  fontFaces?: FontFacesSpecification;
};

function buildMapLayers(p: RheoMapPalette, options?: MapStyleOptions): LayerSpecification[] {
  const labelRegular = options?.italicLabels ? FONT_ITALIC : FONT_REGULAR;
  const labelBold = options?.italicLabels ? FONT_ITALIC : FONT_BOLD;
  const waterOutlineWidth = options?.waterOutlineWidth ?? 0.8;
  const waterOutlineMinzoom = options?.waterOutlineMinzoom ?? 10;
  const waterOutlineOpacity = options?.waterOutlineOpacity ?? 0.65;

  return [
    // 1. Background (Rheo ice-sage land)
    {
      id: 'background',
      type: 'background',
      paint: {
        'background-color': p.land,
      },
    },

    // 2. Landuse & Landcover (clean flat blocks)
    {
      id: 'landuse_residential',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landuse',
      minzoom: 9,
      filter: ['==', ['get', 'class'], 'residential'],
      paint: {
        'fill-color': p.residential,
        'fill-opacity': linearStops([
          [9, 0],
          [11, 0.85],
        ]),
      },
    },
    {
      id: 'landuse_industrial',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landuse',
      minzoom: 11,
      filter: ['match', ['get', 'class'], ['industrial', 'commercial', 'retail'], true, false],
      paint: {
        'fill-color': p.industrial,
        'fill-opacity': 0.8,
      },
    },
    {
      id: 'landuse_hospital',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landuse',
      minzoom: 12,
      filter: ['==', ['get', 'class'], 'hospital'],
      paint: {
        'fill-color': p.hospital,
      },
    },
    {
      id: 'landuse_school',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landuse',
      minzoom: 12,
      filter: ['match', ['get', 'class'], ['school', 'college', 'university', 'stadium'], true, false],
      paint: {
        'fill-color': p.campus,
      },
    },
    {
      id: 'landcover_sand',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landcover',
      minzoom: 9,
      filter: ['==', ['get', 'class'], 'sand'],
      paint: {
        'fill-color': p.sand,
      },
    },
    {
      id: 'landcover_wood',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landcover',
      minzoom: 7,
      filter: ['match', ['get', 'class'], ['wood', 'forest'], true, false],
      paint: {
        'fill-color': p.wood,
        'fill-opacity': linearStops([
          [7, 0.5],
          [11, 0.85],
        ]),
      },
    },
    {
      id: 'landcover_grass',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landcover',
      minzoom: 10,
      filter: ['==', ['get', 'class'], 'grass'],
      paint: {
        'fill-color': p.grass,
        'fill-opacity': 0.85,
      },
    },
    {
      id: 'park',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'park',
      filter: IS_POLYGON,
      paint: {
        'fill-color': p.park,
        'fill-opacity': 0.92,
      },
    },
    {
      id: 'park_outline',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'park',
      minzoom: 12,
      filter: IS_POLYGON,
      paint: {
        'line-color': p.parkOutline,
        'line-width': 1,
      },
    },
    {
      id: 'landuse_pitch',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landuse',
      minzoom: 13,
      filter: ['match', ['get', 'class'], ['pitch', 'track', 'playground'], true, false],
      paint: {
        'fill-color': p.grass,
      },
    },
    {
      id: 'landuse_cemetery',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landuse',
      minzoom: 12,
      filter: ['==', ['get', 'class'], 'cemetery'],
      paint: {
        'fill-color': p.cemetery,
      },
    },
    {
      id: 'landcover_wetland',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'landcover',
      minzoom: 12,
      filter: ['==', ['get', 'class'], 'wetland'],
      paint: {
        'fill-color': p.wetland,
        'fill-opacity': 0.65,
      },
    },

    // 3. Water & Waterways
    {
      id: 'waterway_tunnel',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'waterway',
      minzoom: 13,
      filter: IS_TUNNEL,
      paint: {
        'line-color': p.waterTunnel,
        'line-width': linearStops([
          [13, 1.2],
          [17, 3.5],
        ]),
        'line-dasharray': [3, 2],
      },
    },
    {
      id: 'waterway_other',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'waterway',
      minzoom: 12,
      filter: ['all', ['!=', ['get', 'class'], 'river'], ['!=', ['get', 'brunnel'], 'tunnel']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': p.water,
        'line-width': expWidth(1.4, [
          [12, 1],
          [16, 2.8],
          [18, 5],
        ]),
      },
    },
    {
      id: 'waterway_river',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'waterway',
      minzoom: 8,
      filter: ['all', ['==', ['get', 'class'], 'river'], ['!=', ['get', 'brunnel'], 'tunnel']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': p.water,
        'line-width': expWidth(1.4, [
          [8, 1],
          [12, 2.4],
          [16, 6],
          [18, 11],
        ]),
      },
    },
    {
      id: 'water',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'water',
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: {
        'fill-color': p.water,
      },
    },
    {
      id: 'water_outline',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'water',
      minzoom: waterOutlineMinzoom,
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: {
        'line-color': p.waterStroke,
        'line-width': waterOutlineWidth,
        'line-opacity': waterOutlineOpacity,
      },
    },

    // 4. Aeroway (airports & runways)
    {
      id: 'aeroway_area',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'aeroway',
      minzoom: 10,
      filter: IS_POLYGON,
      paint: {
        'fill-color': p.aerodrome,
      },
    },
    {
      id: 'aeroway_taxiway',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'aeroway',
      minzoom: 12,
      filter: ['all', IS_LINE, ['==', ['get', 'class'], 'taxiway']],
      paint: {
        'line-color': p.runway,
        'line-width': expWidth(1.5, [
          [12, 1.2],
          [16, 6],
        ]),
      },
    },
    {
      id: 'aeroway_runway',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'aeroway',
      minzoom: 10,
      filter: ['all', IS_LINE, ['==', ['get', 'class'], 'runway']],
      paint: {
        'line-color': p.runway,
        'line-width': expWidth(1.5, [
          [10, 2],
          [14, 10],
          [17, 26],
        ]),
      },
    },

    // 5. Flat 2D Buildings (crisp geometric footprints, zero 3D extrusions)
    {
      id: 'building',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'building',
      minzoom: 13.5,
      paint: {
        'fill-color': p.buildingFill,
        'fill-opacity': linearStops([
          [13.5, 0],
          [14.5, 0.72],
          [16, 0.9],
        ]),
      },
    },
    {
      id: 'building_outline',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'building',
      minzoom: 15,
      paint: {
        'line-color': p.buildingOutline,
        'line-width': 0.85,
        'line-opacity': linearStops([
          [15, 0],
          [16, 0.85],
        ]),
      },
    },

    // 6. Tunnels (casings, then exact `tunnel_*` drivable fills for `road-snap.ts`)
    roadLineLayer(
      'tunnel_service_track_casing',
      ['all', IS_TUNNEL, FILTER_SERVICE_TRACK_CLASSES],
      p.tunnelCasing,
      WIDTHS.serviceCasing,
      { minzoom: 14, cap: 'butt', dasharray: [2, 2], opacity: 0.7 },
    ),
    roadLineLayer(
      'tunnel_minor_casing',
      ['all', IS_TUNNEL, FILTER_MINOR_CLASSES],
      p.tunnelCasing,
      WIDTHS.minorCasing,
      { minzoom: 13, cap: 'butt', dasharray: [2, 2], opacity: 0.75 },
    ),
    roadLineLayer(
      'tunnel_link_casing',
      ['all', IS_TUNNEL, FILTER_LINK_CLASSES],
      p.tunnelCasing,
      WIDTHS.linkCasing,
      { minzoom: 13, cap: 'butt', dasharray: [2, 2], opacity: 0.75 },
    ),
    roadLineLayer(
      'tunnel_secondary_tertiary_casing',
      ['all', IS_TUNNEL, FILTER_SECONDARY_TERTIARY_CLASSES],
      p.tunnelCasing,
      WIDTHS.secondaryCasing,
      { minzoom: 11, cap: 'butt', dasharray: [2, 2], opacity: 0.8 },
    ),
    roadLineLayer(
      'tunnel_trunk_primary_casing',
      ['all', IS_TUNNEL, FILTER_TRUNK_PRIMARY_CLASSES],
      p.tunnelCasing,
      WIDTHS.primaryCasing,
      { minzoom: 9, cap: 'butt', dasharray: [2, 2], opacity: 0.8 },
    ),
    roadLineLayer(
      'tunnel_motorway_link_casing',
      ['all', IS_TUNNEL, FILTER_MOTORWAY_LINK],
      p.tunnelCasing,
      WIDTHS.motorwayLinkCasing,
      { minzoom: 12, cap: 'butt', dasharray: [2, 2], opacity: 0.8 },
    ),
    roadLineLayer(
      'tunnel_motorway_casing',
      ['all', IS_TUNNEL, FILTER_MOTORWAY_MAIN],
      p.tunnelCasing,
      WIDTHS.motorwayCasing,
      { minzoom: 7, cap: 'butt', dasharray: [2, 2], opacity: 0.85 },
    ),
    roadLineLayer(
      'tunnel_motorway_link',
      ['all', IS_TUNNEL, FILTER_MOTORWAY_LINK],
      p.tunnelMotorwayFill,
      WIDTHS.motorwayLinkFill,
      { minzoom: 12, cap: 'butt', opacity: 0.8 },
    ),
    roadLineLayer(
      'tunnel_service_track',
      ['all', IS_TUNNEL, FILTER_SERVICE_TRACK_CLASSES],
      p.tunnelFill,
      WIDTHS.serviceFill,
      { minzoom: 14, cap: 'butt', opacity: 0.75 },
    ),
    roadLineLayer(
      'tunnel_link',
      ['all', IS_TUNNEL, FILTER_LINK_CLASSES],
      p.tunnelFill,
      WIDTHS.linkFill,
      { minzoom: 13, cap: 'butt', opacity: 0.78 },
    ),
    roadLineLayer(
      'tunnel_minor',
      ['all', IS_TUNNEL, FILTER_MINOR_CLASSES],
      p.tunnelFill,
      WIDTHS.minorFill,
      { minzoom: 13, cap: 'butt', opacity: 0.8 },
    ),
    roadLineLayer(
      'tunnel_secondary_tertiary',
      ['all', IS_TUNNEL, FILTER_SECONDARY_TERTIARY_CLASSES],
      p.tunnelSecondaryFill,
      WIDTHS.secondaryFill,
      { minzoom: 11, cap: 'butt', opacity: 0.84 },
    ),
    roadLineLayer(
      'tunnel_trunk_primary',
      ['all', IS_TUNNEL, FILTER_TRUNK_PRIMARY_CLASSES],
      p.tunnelPrimaryFill,
      WIDTHS.primaryFill,
      { minzoom: 9, cap: 'butt', opacity: 0.86 },
    ),
    roadLineLayer(
      'tunnel_motorway',
      ['all', IS_TUNNEL, FILTER_MOTORWAY_MAIN],
      p.tunnelMotorwayFill,
      WIDTHS.motorwayFill,
      { minzoom: 7, cap: 'butt', opacity: 0.85 },
    ),

    // 7. Surface pedestrian plazas, footways, and rail
    {
      id: 'road_area_pedestrian',
      type: 'fill',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'transportation',
      minzoom: 14,
      filter: ['all', IS_POLYGON, ['match', ['get', 'class'], ['pedestrian', 'path'], true, false]],
      paint: {
        'fill-color': p.pedestrianArea,
        'fill-outline-color': p.serviceCasing,
      },
    },
    roadLineLayer(
      'road_path',
      ['all', NOT_BRUNNEL, IS_LINE, ['match', ['get', 'class'], ['path', 'pedestrian'], true, false]],
      p.path,
      linearStops([
        [14, 0.8],
        [17, 2],
      ]),
      { minzoom: 14.5, cap: 'butt', dasharray: [2, 1.5], opacity: 0.8 },
    ),
    roadLineLayer(
      'road_rail',
      ['all', NOT_BRUNNEL, ['match', ['get', 'class'], ['rail', 'transit'], true, false]],
      p.rail,
      linearStops([
        [12, 0.8],
        [16, 1.6],
      ]),
      { minzoom: 12, cap: 'butt', opacity: 0.7 },
    ),
    roadLineLayer(
      'road_rail_dash',
      ['all', NOT_BRUNNEL, ['match', ['get', 'class'], ['rail', 'transit'], true, false]],
      p.land,
      linearStops([
        [12, 0.5],
        [16, 1.1],
      ]),
      { minzoom: 13, cap: 'butt', dasharray: [3, 3], opacity: 0.8 },
    ),

    // 8. Surface Road Casings
    roadLineLayer(
      'road_service_track_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_SERVICE_TRACK_CLASSES],
      p.serviceCasing,
      WIDTHS.serviceCasing,
      { minzoom: 13.5 },
    ),
    roadLineLayer(
      'road_minor_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_MINOR_CLASSES],
      p.minorCasing,
      WIDTHS.minorCasing,
      { minzoom: 12.5 },
    ),
    roadLineLayer(
      'road_link_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_LINK_CLASSES],
      p.linkCasing,
      WIDTHS.linkCasing,
      { minzoom: 13 },
    ),
    roadLineLayer(
      'road_secondary_tertiary_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_SECONDARY_TERTIARY_CLASSES],
      p.secondaryCasing,
      WIDTHS.secondaryCasing,
      { minzoom: 10.5 },
    ),
    roadLineLayer(
      'road_trunk_primary_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_TRUNK_PRIMARY_CLASSES],
      p.primaryCasing,
      WIDTHS.primaryCasing,
      { minzoom: 8 },
    ),
    roadLineLayer(
      'road_motorway_link_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_MOTORWAY_LINK],
      p.motorwayLinkCasing,
      WIDTHS.motorwayLinkCasing,
      { minzoom: 12 },
    ),
    roadLineLayer(
      'road_motorway_casing',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_MOTORWAY_MAIN],
      p.motorwayCasing,
      WIDTHS.motorwayCasing,
      { minzoom: 6 },
    ),

    // 9. Surface Road Fills (exact `road_*` IDs used by `DRIVABLE_ROAD_LAYER_IDS`)
    roadLineLayer(
      'road_service_track',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_SERVICE_TRACK_CLASSES],
      p.serviceFill,
      WIDTHS.serviceFill,
      { minzoom: 13.5 },
    ),
    roadLineLayer(
      'road_minor',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_MINOR_CLASSES],
      p.minorFill,
      WIDTHS.minorFill,
      { minzoom: 12.5 },
    ),
    roadLineLayer(
      'road_link',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_LINK_CLASSES],
      p.linkFill,
      WIDTHS.linkFill,
      { minzoom: 13 },
    ),
    roadLineLayer(
      'road_secondary_tertiary',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_SECONDARY_TERTIARY_CLASSES],
      p.secondaryFill,
      WIDTHS.secondaryFill,
      { minzoom: 10.5 },
    ),
    roadLineLayer(
      'road_trunk_primary',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_TRUNK_PRIMARY_CLASSES],
      p.primaryFill,
      WIDTHS.primaryFill,
      { minzoom: 8 },
    ),
    roadLineLayer(
      'road_motorway_link',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_MOTORWAY_LINK],
      p.motorwayLinkFill,
      WIDTHS.motorwayLinkFill,
      { minzoom: 12 },
    ),
    roadLineLayer(
      'road_motorway',
      ['all', NOT_BRUNNEL, IS_LINE, FILTER_MOTORWAY_MAIN],
      p.motorwayFill,
      WIDTHS.motorwayFill,
      { minzoom: 5 },
    ),

    // 10. Bridges (casings then exact `bridge_*` IDs used by `DRIVABLE_ROAD_LAYER_IDS`)
    roadLineLayer(
      'bridge_service_track_casing',
      ['all', IS_BRIDGE, IS_LINE, FILTER_SERVICE_TRACK_CLASSES],
      p.bridgeCasing,
      WIDTHS.serviceCasing,
      { minzoom: 13.5, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_street_casing',
      ['all', IS_BRIDGE, IS_LINE, FILTER_MINOR_CLASSES],
      p.bridgeCasing,
      WIDTHS.minorCasing,
      { minzoom: 12.5, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_link_casing',
      ['all', IS_LINE, FILTER_BRIDGE_LINK],
      p.bridgeCasing,
      WIDTHS.linkCasing,
      { minzoom: 13, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_secondary_tertiary_casing',
      ['all', IS_BRIDGE, IS_LINE, FILTER_SECONDARY_TERTIARY_CLASSES],
      p.bridgeCasing,
      WIDTHS.secondaryCasing,
      { minzoom: 10.5, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_trunk_primary_casing',
      ['all', IS_BRIDGE, IS_LINE, FILTER_TRUNK_PRIMARY_CLASSES],
      p.bridgeCasing,
      WIDTHS.primaryCasing,
      { minzoom: 8, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_motorway_link_casing',
      ['all', IS_BRIDGE, IS_LINE, FILTER_MOTORWAY_LINK],
      p.bridgeCasing,
      WIDTHS.motorwayLinkCasing,
      { minzoom: 12, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_motorway_casing',
      ['all', IS_BRIDGE, IS_LINE, FILTER_MOTORWAY_MAIN],
      p.bridgeCasing,
      WIDTHS.motorwayCasing,
      { minzoom: 6, cap: 'butt' },
    ),
    roadLineLayer(
      'bridge_service_track',
      ['all', IS_BRIDGE, IS_LINE, FILTER_SERVICE_TRACK_CLASSES],
      p.serviceFill,
      WIDTHS.serviceFill,
      { minzoom: 13.5 },
    ),
    roadLineLayer(
      'bridge_street',
      ['all', IS_BRIDGE, IS_LINE, FILTER_MINOR_CLASSES],
      p.minorFill,
      WIDTHS.minorFill,
      { minzoom: 12.5 },
    ),
    roadLineLayer(
      'bridge_link',
      ['all', IS_LINE, FILTER_BRIDGE_LINK],
      p.linkFill,
      WIDTHS.linkFill,
      { minzoom: 13 },
    ),
    roadLineLayer(
      'bridge_secondary_tertiary',
      ['all', IS_BRIDGE, IS_LINE, FILTER_SECONDARY_TERTIARY_CLASSES],
      p.secondaryFill,
      WIDTHS.secondaryFill,
      { minzoom: 10.5 },
    ),
    roadLineLayer(
      'bridge_trunk_primary',
      ['all', IS_BRIDGE, IS_LINE, FILTER_TRUNK_PRIMARY_CLASSES],
      p.primaryFill,
      WIDTHS.primaryFill,
      { minzoom: 8 },
    ),
    roadLineLayer(
      'bridge_motorway_link',
      ['all', IS_BRIDGE, IS_LINE, FILTER_MOTORWAY_LINK],
      p.motorwayLinkFill,
      WIDTHS.motorwayLinkFill,
      { minzoom: 12 },
    ),
    roadLineLayer(
      'bridge_motorway',
      ['all', IS_BRIDGE, IS_LINE, FILTER_MOTORWAY_MAIN],
      p.motorwayFill,
      WIDTHS.motorwayFill,
      { minzoom: 6 },
    ),

    // 11. Subtle one-way street arrows (pure glyph, zero sprite sheet needed)
    {
      id: 'road_oneway_arrow',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'transportation',
      minzoom: 16,
      filter: [
        'all',
        IS_LINE,
        ['==', ['get', 'oneway'], 1],
        ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'], true, false],
      ],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 110,
        'text-field': '›',
        'text-font': FONT_BOLD,
        'text-size': 15,
        'text-keep-upright': false,
        'text-rotation-alignment': 'map',
      },
      paint: {
        'text-color': p.onewayArrow,
        'text-opacity': 0.5,
      },
    },
    {
      id: 'road_oneway_arrow_opposite',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'transportation',
      minzoom: 16,
      filter: [
        'all',
        IS_LINE,
        ['==', ['get', 'oneway'], -1],
        ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'], true, false],
      ],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 110,
        'text-field': '‹',
        'text-font': FONT_BOLD,
        'text-size': 15,
        'text-keep-upright': false,
        'text-rotation-alignment': 'map',
      },
      paint: {
        'text-color': p.onewayArrow,
        'text-opacity': 0.5,
      },
    },

    // 12. Administrative Boundaries
    {
      id: 'boundary_state',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'boundary',
      minzoom: 5,
      filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
      paint: {
        'line-color': p.boundaryState,
        'line-width': 1,
        'line-dasharray': [4, 3],
      },
    },
    {
      id: 'boundary_country',
      type: 'line',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'boundary',
      minzoom: 2,
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      paint: {
        'line-color': p.boundaryCountry,
        'line-width': linearStops([
          [2, 0.8],
          [8, 1.8],
        ]),
      },
    },

    // 13. Clean Typography Labels (Spanish-first, high legibility, zero POI clutter)
    {
      id: 'waterway_label',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'waterway',
      minzoom: 13,
      filter: IS_LINE,
      layout: {
        'symbol-placement': 'line',
        'text-field': LABEL_SPANISH,
        'text-font': FONT_ITALIC,
        'text-size': 11,
        'text-letter-spacing': 0.08,
      },
      paint: {
        'text-color': p.textWater,
        'text-halo-color': p.haloWater,
        'text-halo-width': 1.4,
      },
    },
    {
      id: 'water_name_label',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'water_name',
      minzoom: 6,
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': FONT_ITALIC,
        'text-size': linearStops([
          [6, 11],
          [12, 13],
        ]),
        'text-letter-spacing': 0.12,
        'text-max-width': 8,
      },
      paint: {
        'text-color': p.textWater,
        'text-halo-color': p.haloWater,
        'text-halo-width': 1.5,
      },
    },
    {
      id: 'park_label',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'park',
      minzoom: 12.5,
      filter: ['all', ['has', 'name'], ['<=', ['coalesce', ['get', 'rank'], 10], 5]],
      layout: {
        'text-field': LABEL_LOCAL,
        'text-font': labelBold,
        'text-size': linearStops([
          [12.5, 10.5],
          [16, 12],
        ]),
        'text-max-width': 9,
      },
      paint: {
        'text-color': p.textPark,
        'text-halo-color': p.haloLand,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: 'highway_name_minor',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'transportation_name',
      minzoom: 15,
      filter: ['all', IS_LINE, ['match', ['get', 'class'], ['minor', 'service', 'track'], true, false]],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 320,
        'text-field': LABEL_LOCAL,
        'text-font': labelRegular,
        'text-size': linearStops([
          [15, 10.5],
          [18, 12.5],
        ]),
        'text-max-angle': 30,
        'text-padding': 4,
      },
      paint: {
        'text-color': p.textSecondary,
        'text-halo-color': p.haloLight,
        'text-halo-width': 1.8,
        'text-halo-blur': 0.3,
      },
    },
    {
      id: 'highway_name_major',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'transportation_name',
      minzoom: 12.5,
      filter: ['all', IS_LINE, ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary', 'trunk'], true, false]],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 360,
        'text-field': LABEL_LOCAL,
        'text-font': labelBold,
        'text-size': linearStops([
          [12.5, 10.5],
          [15, 12],
          [18, 13.5],
        ]),
        'text-max-angle': 30,
        'text-padding': 6,
      },
      paint: {
        'text-color': p.textPrimary,
        'text-halo-color': p.haloLight,
        'text-halo-width': 2,
        'text-halo-blur': 0.3,
      },
    },
    {
      id: 'highway_name_motorway',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'transportation_name',
      minzoom: 11.5,
      filter: ['all', IS_LINE, ['==', ['get', 'class'], 'motorway']],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 420,
        'text-field': LABEL_LOCAL,
        'text-font': labelBold,
        'text-size': linearStops([
          [11.5, 10.5],
          [15, 12.5],
        ]),
        'text-max-angle': 25,
        'text-padding': 8,
      },
      paint: {
        'text-color': p.textPrimary,
        'text-halo-color': p.haloLand,
        'text-halo-width': 2,
        'text-halo-blur': 0.3,
      },
    },
    {
      id: 'poi_transit_landmark',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'poi',
      minzoom: 15,
      filter: [
        'all',
        ['has', 'name'],
        ['match', ['get', 'class'], ['railway', 'hospital', 'stadium', 'college'], true, false],
        ['<=', ['coalesce', ['get', 'rank'], 10], 5],
      ],
      layout: {
        'text-field': LABEL_LOCAL,
        'text-font': labelBold,
        'text-size': 10.5,
        'text-max-width': 9,
        'text-padding': 6,
      },
      paint: {
        'text-color': p.textMuted,
        'text-halo-color': p.haloLand,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: 'place_neighbourhood',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 12,
      maxzoom: 16.5,
      filter: ['match', ['get', 'class'], ['suburb', 'quarter', 'neighbourhood'], true, false],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.12,
        'text-size': linearStops([
          [12, 10],
          [14.5, 11.5],
        ]),
        'text-max-width': 9,
        'text-padding': 8,
      },
      paint: {
        'text-color': p.textSecondary,
        'text-opacity': linearStops([
          [12, 0.85],
          [15.5, 0.72],
          [16.5, 0],
        ]),
        'text-halo-color': p.haloLand,
        'text-halo-width': 1.8,
        'text-halo-blur': 0.5,
      },
    },
    {
      id: 'place_village',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 10,
      maxzoom: 15,
      filter: ['==', ['get', 'class'], 'village'],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-size': linearStops([
          [10, 10.5],
          [14, 12.5],
        ]),
        'text-max-width': 8,
      },
      paint: {
        'text-color': p.textSecondary,
        'text-halo-color': p.haloLand,
        'text-halo-width': 1.8,
      },
    },
    {
      id: 'place_town',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 7,
      maxzoom: 14.5,
      filter: ['==', ['get', 'class'], 'town'],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-size': linearStops([
          [7, 11],
          [13, 14],
        ]),
        'text-max-width': 8,
      },
      paint: {
        'text-color': p.textPrimary,
        'text-halo-color': p.haloLand,
        'text-halo-width': 2,
      },
    },
    {
      id: 'place_city',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 4,
      maxzoom: 14,
      filter: ['all', ['==', ['get', 'class'], 'city'], ['!=', ['get', 'capital'], 2]],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-size': linearStops([
          [4, 11],
          [10, 15],
          [13, 17],
        ]),
        'text-max-width': 9,
      },
      paint: {
        'text-color': p.textPrimary,
        'text-halo-color': p.haloLand,
        'text-halo-width': 2.2,
      },
    },
    {
      id: 'place_city_capital',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 3,
      maxzoom: 13.5,
      filter: ['all', ['==', ['get', 'class'], 'city'], ['==', ['get', 'capital'], 2]],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-size': linearStops([
          [3, 12],
          [9, 16],
          [13, 19],
        ]),
        'text-max-width': 9,
      },
      paint: {
        'text-color': p.textPrimary,
        'text-halo-color': p.haloLand,
        'text-halo-width': 2.2,
      },
    },
    {
      id: 'place_state',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 5,
      maxzoom: 9,
      filter: ['==', ['get', 'class'], 'state'],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.14,
        'text-size': 10.5,
        'text-max-width': 8,
      },
      paint: {
        'text-color': p.textMuted,
        'text-halo-color': p.haloLand,
        'text-halo-width': 1.6,
      },
    },
    {
      id: 'place_country',
      type: 'symbol',
      source: OPENMAPTILES_SOURCE,
      'source-layer': 'place',
      minzoom: 2,
      maxzoom: 7,
      filter: ['==', ['get', 'class'], 'country'],
      layout: {
        'text-field': LABEL_SPANISH,
        'text-font': labelBold,
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.16,
        'text-size': linearStops([
          [2, 10],
          [6, 14],
        ]),
        'text-max-width': 8,
      },
      paint: {
        'text-color': p.textPrimary,
        'text-halo-color': p.haloLand,
        'text-halo-width': 2,
      },
    },
  ];
}

/**
 * Builds a fresh MapLibre Style v8 specification object from any `RheoMapPalette`.
 * Always builds a new object so MapLibre GL JS can never mutate shared module state across mounts.
 */
export function buildMapStyleFromPalette(
  palette: RheoMapPalette,
  name: string,
  options?: MapStyleOptions,
): StyleSpecification {
  return {
    version: 8,
    name,
    sources: {
      [OPENMAPTILES_SOURCE]: {
        type: 'vector',
        url: OPENFREEMAP_TILEJSON_URL,
      },
    },
    glyphs: OPENFREEMAP_GLYPHS_URL,
    ...(options?.fontFaces ? { 'font-faces': options.fontFaces } : {}),
    layers: buildMapLayers(palette, options),
  };
}

/**
 * Returns a fresh MapLibre Style v8 specification object for Rheo's default flat branded map.
 */
export function createRheoMapStyle(options?: Pick<MapStyleOptions, 'fontFaces'>): StyleSpecification {
  return buildMapStyleFromPalette(RHEO_MAP_PALETTE, 'Rheo Flat', options);
}

/** Stable pre-serialized Style JSON string for `@maplibre/maplibre-react-native`'s `<Map mapStyle={...} />`. */
export const RHEO_MAP_STYLE_JSON = JSON.stringify(createRheoMapStyle());
