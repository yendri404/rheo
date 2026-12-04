export type LatLng = { lat: number; lng: number };

/**
 * Decodes an Encoded Polyline string into GeoJSON `[lng, lat]` coordinates.
 * Use `precision = 1e5` for Google/OSRM polyline5 and `precision = 1e6` for Valhalla polyline6.
 */
export function decodePolyline(encoded: string, precision = 1e5): [number, number][] {
  const coords: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dLat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    result = 0;
    shift = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dLng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += dLng;

    coords.push([lng / precision, lat / precision]);
  }

  return coords;
}

/**
 * Spatial grid step (~37 m at the equator): nearby GPS fixes share the same cache entry,
 * dramatically reducing Google Routes API calls without noticeably shifting route geometry.
 */
const GRID_PRECISION = 3000;

function snap(value: number): string {
  return (Math.round(value * GRID_PRECISION) / GRID_PRECISION).toFixed(4);
}

export function routeCacheKey(origin: LatLng, destination: LatLng): string {
  return `${snap(origin.lat)},${snap(origin.lng)}->${snap(destination.lat)},${snap(destination.lng)}`;
}
