/**
 * Shared MapLibre GPU symbol-layer marker definitions (IDs, zoom-based scaling, and GeoJSON helpers).
 * Kept free of React Native / Expo imports so it runs under `node --test`.
 *
 * Source artwork:
 * - `mobile/assets/driver.svg` -> `driver-marker*.png` (38pt logical, centered on circle)
 * - `mobile/assets/passenger.svg` -> `passenger-marker*.png` (28x47pt logical, centered on circle)
 * - `passenger-dot*.png` (28x28pt logical, circle only when passenger heading is unknown)
 */

export const MARKER_IMAGE_IDS = {
  driver: 'driver-marker',
  passenger: 'passenger-marker',
  passengerDot: 'passenger-dot',
  pillSelected: 'passenger-pill-selected',
  pillNearest: 'passenger-pill-nearest',
  pillOther: 'passenger-pill-other',
  tailSelected: 'passenger-tail-selected',
  tailOther: 'passenger-tail-other',
} as const;

export const DRIVER_LOGICAL_SIZE = 38;
export const PASSENGER_DOT_LOGICAL_SIZE = 28;
export const PASSENGER_LOGICAL_WIDTH = 39;
export const PASSENGER_LOGICAL_HEIGHT = 76;

/**
 * Zoom stops where markers scale down for long routes (zoomed out) and cap at 1.22x at street level
 * (`zoom >= 15`) so GPS markers stay clearly readable while driving without overwhelming long routes.
 */
export const MARKER_ZOOM_STOPS: ReadonlyArray<readonly [zoom: number, scale: number]> = [
  [10, 0.86],
  [12, 0.98],
  [14, 1.12],
  [15, 1.22],
];

/** Pure equivalent of the MapLibre `interpolate` zoom curve for unit testing. */
export function markerScaleForZoom(zoom: number): number {
  const first = MARKER_ZOOM_STOPS[0]!;
  const last = MARKER_ZOOM_STOPS[MARKER_ZOOM_STOPS.length - 1]!;
  if (zoom <= first[0]) return first[1];
  if (zoom >= last[0]) return last[1];
  for (let i = 0; i < MARKER_ZOOM_STOPS.length - 1; i += 1) {
    const [z0, s0] = MARKER_ZOOM_STOPS[i]!;
    const [z1, s1] = MARKER_ZOOM_STOPS[i + 1]!;
    if (zoom >= z0 && zoom <= z1) {
      const t = (zoom - z0) / (z1 - z0);
      return s0 + (s1 - s0) * t;
    }
  }
  return last[1];
}

/** MapLibre `icon-size` expression for the driver arrow marker. */
export const DRIVER_ICON_SIZE_EXPRESSION = [
  'interpolate',
  ['linear'],
  ['zoom'],
  10,
  0.86,
  12,
  0.98,
  14,
  1.12,
  15,
  1.22,
] as const;

/** MapLibre `icon-size` expression for passenger markers, supporting optional per-feature `scale`. */
export const PASSENGER_ICON_SIZE_EXPRESSION = [
  'interpolate',
  ['linear'],
  ['zoom'],
  10,
  ['*', 0.86, ['coalesce', ['get', 'scale'], 1]],
  12,
  ['*', 0.98, ['coalesce', ['get', 'scale'], 1]],
  14,
  ['*', 1.12, ['coalesce', ['get', 'scale'], 1]],
  15,
  ['*', 1.22, ['coalesce', ['get', 'scale'], 1]],
] as const;

/** MapLibre `text-size` expression for passenger name labels on the driver's map. */
export const PASSENGER_TEXT_SIZE_EXPRESSION = [
  'interpolate',
  ['linear'],
  ['zoom'],
  10,
  11.5,
  12,
  12.5,
  14,
  13.5,
  15,
  14,
] as const;

export const EMPTY_FEATURE_COLLECTION: GeoJSON.FeatureCollection<GeoJSON.Point> = {
  type: 'FeatureCollection',
  features: [],
};

export function singlePointGeoJson(
  point: { lat: number; lng: number } | null,
  properties: Record<string, unknown>,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  if (!point) return EMPTY_FEATURE_COLLECTION;
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
        properties,
      },
    ],
  };
}
