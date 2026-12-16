import type { StyleSpecification } from 'maplibre-gl';
import {
  buildMapStyleFromPalette,
  createRheoMapStyle,
  type RheoMapPalette,
} from './map-style.ts';

/**
 * "Piruleta Caramelo Remix" — ultra-colorful lollipop/candy flat 2D map theme for the PWA.
 *
 * Enabled only when `EXPO_PUBLIC_MAP_THEME` is set to `candy` (or `piruleta` / `caramelo`);
 * otherwise the PWA always renders the default branded `Rheo Flat` style from `map-style.ts`.
 *
 * Shares the exact same vector layer schema and `DRIVABLE_ROAD_LAYER_IDS` so client-side street
 * snapping, markers, and route lines work identically.
 */
export const CANDY_MAP_PALETTE = {
  // Cotton-candy ground & sweet pastel urban blocks
  land: '#FFF0F6',
  residential: '#FFE3F0',
  industrial: '#EFE0FF',
  campus: '#DFF7FF',
  hospital: '#FFE5EC',
  sand: '#FFF0B5',

  // Electric gummy-mint & green-apple parks and mountains
  park: '#7DF2B2',
  parkOutline: '#34D38B',
  grass: '#96F7A4',
  wood: '#5BE59F',
  cemetery: '#A7F0D1',
  wetland: '#7EECE8',

  // Blue-raspberry slushie water
  water: '#3AD5FF',
  waterStroke: '#00A8E8',
  waterTunnel: '#8CE7FF',

  // Bubblegum-lavender flat 2D candy buildings
  buildingFill: '#F5B8E6',
  buildingOutline: '#D97BC5',

  // Grape-candy aeroways
  aerodrome: '#E7D4FF',
  runway: '#C9A4FF',

  // Lollipop rainbow road hierarchy:
  // - Local streets: vanilla frosting white with bubblegum-pink casing
  // - Secondary/tertiary avenues: bright lemon-pop yellow with tangerine casing
  // - Primary/trunk avenues: strawberry-lollipop pink with cherry-fuchsia casing
  // - Links/ramps: peach-orange caramel
  // - Motorways: electric grape-candy purple
  path: '#FF9BD2',
  pedestrianArea: '#FFF7D6',
  serviceFill: '#FFFDF7',
  serviceCasing: '#FFB3D9',
  minorFill: '#FFFFFF',
  minorCasing: '#FF8AC6',
  secondaryFill: '#FFE45E',
  secondaryCasing: '#FF9E2C',
  primaryFill: '#FF7EB6',
  primaryCasing: '#E63986',
  linkFill: '#FFB36B',
  linkCasing: '#F26A2E',
  motorwayFill: '#9B5DE5',
  motorwayCasing: '#6A1FC2',
  motorwayLinkFill: '#B983FF',
  motorwayLinkCasing: '#7C3AED',
  tunnelFill: '#FFF4F9',
  tunnelSecondaryFill: '#FFF0A8',
  tunnelPrimaryFill: '#FFB5D6',
  tunnelMotorwayFill: '#CBB0F5',
  tunnelCasing: '#C77DFF',
  bridgeCasing: '#FF3B9A',
  rail: '#00BBF9',
  onewayArrow: '#D91E85',

  // Boundaries
  boundaryCountry: '#FF2A85',
  boundaryState: '#B57BFF',

  // High-contrast dark-grape & berry typography
  textPrimary: '#5B146B',
  textSecondary: '#9D1C6E',
  textMuted: '#7B3FA0',
  textPark: '#0C7A4B',
  textWater: '#005F8C',
  haloLight: '#FFFFFF',
  haloLand: '#FFF5FA',
  haloWater: '#C7F3FF',
} as const satisfies RheoMapPalette;

export type WebMapTheme = 'default' | 'candy';

const CANDY_THEME_ALIASES = new Set(['candy', 'piruleta', 'caramelo', 'candy-remix', 'piruleta-caramelo']);

/** Resolves `EXPO_PUBLIC_MAP_THEME` to `'candy'` or `'default'`. Unknown/unset values use `'default'`. */
export function resolveWebMapTheme(rawTheme: string | undefined): WebMapTheme {
  const normalized = rawTheme?.trim().toLowerCase();
  if (normalized && CANDY_THEME_ALIASES.has(normalized)) return 'candy';
  return 'default';
}

/** Returns a fresh MapLibre Style v8 specification for the "Piruleta Caramelo Remix" map theme. */
export function createCandyMapStyle(): StyleSpecification {
  return buildMapStyleFromPalette(CANDY_MAP_PALETTE, 'Rheo Piruleta Caramelo Remix');
}

/** Stable pre-serialized Style JSON string for the candy map theme. */
export const CANDY_MAP_STYLE_JSON = JSON.stringify(createCandyMapStyle());

/**
 * Returns the active PWA map style based on `EXPO_PUBLIC_MAP_THEME`.
 * Defaults to `createRheoMapStyle()` when unset or set to any non-candy value.
 */
export function createWebMapStyle(rawTheme: string | undefined = process.env.EXPO_PUBLIC_MAP_THEME): StyleSpecification {
  return resolveWebMapTheme(rawTheme) === 'candy' ? createCandyMapStyle() : createRheoMapStyle();
}
