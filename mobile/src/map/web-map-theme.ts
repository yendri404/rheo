import type { StyleSpecification } from 'maplibre-gl';
import { createCandyMapStyle } from './candy-map-style.ts';
import { createCyberpunkMapStyle } from './cyberpunk-map-style.ts';
import { createComfortaaFontFaces, createRheoMapStyle } from './map-style.ts';
import { createPirateMapStyle } from './pirate-map-style.ts';

export type WebMapTheme = 'default' | 'candy' | 'cyberpunk' | 'pirate';

const THEME_ALIASES: Record<string, WebMapTheme> = {
  candy: 'candy',
  piruleta: 'candy',
  caramelo: 'candy',
  'candy-remix': 'candy',
  'piruleta-caramelo': 'candy',
  cyberpunk: 'cyberpunk',
  cyber: 'cyberpunk',
  neon: 'cyberpunk',
  nightcity: 'cyberpunk',
  pirate: 'pirate',
  pirata: 'pirate',
  tesoro: 'pirate',
  treasure: 'pirate',
  pergamino: 'pirate',
};

/** Resolves `EXPO_PUBLIC_MAP_THEME` into a known PWA map theme, defaulting to `'default'`. */
export function resolveWebMapTheme(rawTheme: string | undefined): WebMapTheme {
  const normalized = rawTheme?.trim().toLowerCase();
  if (!normalized) return 'default';
  return THEME_ALIASES[normalized] ?? 'default';
}

function defaultWebOrigin(): string | null {
  const loc = (globalThis as { location?: { origin?: string } }).location;
  const origin = loc?.origin;
  return typeof origin === 'string' && /^https?:\/\//i.test(origin) ? origin : null;
}

/**
 * Returns the active PWA MapLibre style based on `EXPO_PUBLIC_MAP_THEME`, wired with Rheo's own
 * Comfortaa font faces (served from `/map-fonts/`). Defaults to `createRheoMapStyle()` when unset.
 */
export function createWebMapStyle(
  rawTheme: string | undefined = process.env.EXPO_PUBLIC_MAP_THEME,
  origin: string | null = defaultWebOrigin(),
): StyleSpecification {
  const options = origin ? { fontFaces: createComfortaaFontFaces(origin) } : undefined;
  switch (resolveWebMapTheme(rawTheme)) {
    case 'candy':
      return createCandyMapStyle(options);
    case 'cyberpunk':
      return createCyberpunkMapStyle(options);
    case 'pirate':
      return createPirateMapStyle(options);
    default:
      return createRheoMapStyle(options);
  }
}
