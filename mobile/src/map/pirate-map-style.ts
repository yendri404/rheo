import type { StyleSpecification } from 'maplibre-gl';
import { buildMapStyleFromPalette, type MapStyleOptions, type RheoMapPalette } from './map-style.ts';

/**
 * "Mapa Pirata" — antique Caribbean parchment & sepia-ink nautical treasure chart for the PWA
 * (`EXPO_PUBLIC_MAP_THEME=pirate` or `pirata`).
 */
export const PIRATE_MAP_PALETTE = {
  // Aged golden parchment & weathered vellum
  land: '#E9D8B4',
  residential: '#E2CE9F',
  industrial: '#D9C394',
  campus: '#DFCEA6',
  hospital: '#E5D2AA',
  sand: '#F0E2BE',

  // Hand-tinted antique cartography olive & moss washes
  park: '#C7C996',
  parkOutline: '#8A8D5B',
  grass: '#CED09F',
  wood: '#B8BE86',
  cemetery: '#CEC79E',
  wetland: '#B7C49D',

  // Antique nautical sea-chart water with dark sepia hand-inked coastlines
  water: '#8EB0A8',
  waterStroke: '#4B3822',
  waterTunnel: '#A7C1BA',

  // Sepia-inked woodcut 2D buildings
  buildingFill: '#D5BE90',
  buildingOutline: '#9E8254',

  // Aeroways (weathered parchment landings)
  aerodrome: '#DECBA2',
  runway: '#C5AE7E',

  // Hand-inked trade roads & crimson-wax royal highways:
  // - Trails/paths: dashed sepia treasure-trail ink
  // - Local streets: light cream vellum inked in brown
  // - Secondary/tertiary avenues: warm ochre-gold routes
  // - Primary/trunk avenues: burnished pirate-gold trade roads
  // - Motorways: antique crimson-terracotta king's roads
  path: '#8F6E43',
  pedestrianArea: '#EFE2C4',
  serviceFill: '#EFE2C4',
  serviceCasing: '#B5986B',
  minorFill: '#F6EBD2',
  minorCasing: '#9E7D4F',
  secondaryFill: '#EED59F',
  secondaryCasing: '#876134',
  primaryFill: '#D99B52',
  primaryCasing: '#6E431D',
  linkFill: '#E3B474',
  linkCasing: '#7C5229',
  motorwayFill: '#B84A39',
  motorwayCasing: '#5C1F16',
  motorwayLinkFill: '#CC6554',
  motorwayLinkCasing: '#732A1F',
  tunnelFill: '#E5D5B5',
  tunnelSecondaryFill: '#DFC99D',
  tunnelPrimaryFill: '#D4AB78',
  tunnelMotorwayFill: '#C47D6E',
  tunnelCasing: '#8A6B43',
  bridgeCasing: '#4A2C14',
  rail: '#5E4427',
  onewayArrow: '#7A281D',

  // Boundaries (crimson-ink chart borders)
  boundaryCountry: '#7A281D',
  boundaryState: '#8F6A3E',

  // Antique sepia ink typography with warm vellum halos (never stark white)
  textPrimary: '#3B2310',
  textSecondary: '#5C3B1E',
  textMuted: '#6E4E2E',
  textPark: '#455229',
  textWater: '#244542',
  haloLight: '#F6EBD2',
  haloLand: '#E9D8B4',
  haloWater: '#A5C2BB',
} as const satisfies RheoMapPalette;

/** Returns a fresh MapLibre Style v8 specification for the "Mapa Pirata" treasure-chart theme. */
export function createPirateMapStyle(options?: Pick<MapStyleOptions, 'fontFaces'>): StyleSpecification {
  return buildMapStyleFromPalette(PIRATE_MAP_PALETTE, 'Rheo Mapa Pirata', {
    ...options,
    italicLabels: true,
    waterOutlineWidth: 1.8,
    waterOutlineMinzoom: 4,
    waterOutlineOpacity: 0.85,
  });
}

/** Stable pre-serialized Style JSON string for the Pirate map theme. */
export const PIRATE_MAP_STYLE_JSON = JSON.stringify(createPirateMapStyle());
