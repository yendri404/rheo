import type { StyleSpecification } from 'maplibre-gl';
import { buildMapStyleFromPalette, type MapStyleOptions, type RheoMapPalette } from './map-style.ts';

/**
 * "Cyberpunk Neon" — midnight obsidian grid with electric cyan, hot magenta, and high-voltage
 * yellow arteries for the PWA (`EXPO_PUBLIC_MAP_THEME=cyberpunk`).
 */
export const CYBERPUNK_MAP_PALETTE = {
  // Midnight void & dark synthwave sectors
  land: '#090B16',
  residential: '#0E1122',
  industrial: '#140F26',
  campus: '#0C1A2C',
  hospital: '#1D1025',
  sand: '#161728',

  // Bioluminescent dark-matrix parks & mountains
  park: '#0B2B24',
  parkOutline: '#00FFA6',
  grass: '#0E332A',
  wood: '#08241E',
  cemetery: '#10242B',
  wetland: '#0A2933',

  // Abyssal cyber-sea with glowing cyan coast
  water: '#050A18',
  waterStroke: '#00E5FF',
  waterTunnel: '#0E2840',

  // Holographic blueprint 2D buildings
  buildingFill: '#121933',
  buildingOutline: '#2A4D82',

  // Aeroways
  aerodrome: '#11162B',
  runway: '#27386B',

  // High-voltage Night City road hierarchy:
  // - Local streets: glowing cyber-indigo circuit grid
  // - Secondary/tertiary avenues: electric neon cyan
  // - Primary/trunk avenues: hot synthwave magenta
  // - Motorways: high-voltage Cyberpunk yellow rimmed in hot neon pink
  path: '#2C3F6E',
  pedestrianArea: '#141C38',
  serviceFill: '#1A2444',
  serviceCasing: '#2A3B6B',
  minorFill: '#23335E',
  minorCasing: '#3E5EA8',
  secondaryFill: '#00C8E6',
  secondaryCasing: '#005A78',
  primaryFill: '#FF2A85',
  primaryCasing: '#7A0D44',
  linkFill: '#FF6B9D',
  linkCasing: '#7A1642',
  motorwayFill: '#FFE600',
  motorwayCasing: '#FF007F',
  motorwayLinkFill: '#FFD000',
  motorwayLinkCasing: '#B8005C',
  tunnelFill: '#171E38',
  tunnelSecondaryFill: '#0B4D61',
  tunnelPrimaryFill: '#61183D',
  tunnelMotorwayFill: '#6E600E',
  tunnelCasing: '#3B5085',
  bridgeCasing: '#00F5FF',
  rail: '#B8FF00',
  onewayArrow: '#00F5FF',

  // Boundaries
  boundaryCountry: '#FF2A85',
  boundaryState: '#7B2CBF',

  // High-contrast glowing HUD typography on dark obsidian halos
  textPrimary: '#F4F8FF',
  textSecondary: '#00E5FF',
  textMuted: '#B58CFF',
  textPark: '#00FFA6',
  textWater: '#38BDF8',
  haloLight: '#070A14',
  haloLand: '#090B16',
  haloWater: '#050A18',
} as const satisfies RheoMapPalette;

/** Returns a fresh MapLibre Style v8 specification for the "Cyberpunk Neon" map theme. */
export function createCyberpunkMapStyle(options?: Pick<MapStyleOptions, 'fontFaces'>): StyleSpecification {
  return buildMapStyleFromPalette(CYBERPUNK_MAP_PALETTE, 'Rheo Cyberpunk Neon', {
    ...options,
    waterOutlineWidth: 1.4,
    waterOutlineMinzoom: 6,
    waterOutlineOpacity: 0.9,
  });
}

/** Stable pre-serialized Style JSON string for the Cyberpunk theme. */
export const CYBERPUNK_MAP_STYLE_JSON = JSON.stringify(createCyberpunkMapStyle());
