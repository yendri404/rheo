import { bearingDegrees, normalizeHeading, shortestAngleDelta } from '../location/heading.ts';
import { distanceMeters, type LatLng } from './proximity.ts';

export const OPENMAPTILES_SOURCE_ID = 'openmaptiles';
export const OPENMAPTILES_ROAD_SOURCE_LAYER = 'transportation';

/**
 * Exact non-casing drivable line layers from the OpenFreeMap Liberty style (`openmaptiles` `transportation`).
 * Excludes casings, rail, transit, path, and pedestrian layers so vehicles never snap onto sidewalks or tracks.
 */
export const DRIVABLE_ROAD_LAYER_IDS = [
  // Surface
  'road_motorway',
  'road_trunk_primary',
  'road_secondary_tertiary',
  'road_minor',
  'road_link',
  'road_motorway_link',
  'road_service_track',
  // Bridges
  'bridge_motorway',
  'bridge_trunk_primary',
  'bridge_secondary_tertiary',
  'bridge_street',
  'bridge_link',
  'bridge_motorway_link',
  'bridge_service_track',
  // Tunnels
  'tunnel_motorway',
  'tunnel_trunk_primary',
  'tunnel_secondary_tertiary',
  'tunnel_minor',
  'tunnel_link',
  'tunnel_motorway_link',
  'tunnel_service_track',
] as const;

export type DrivableRoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'minor'
  | 'service';

/**
 * Distance-equivalent penalty (meters) prioritizing avenidas y calles principales over side streets.
 * A primary/trunk road ~15 m further than a minor street still wins, while turning onto a minor
 * street > ~16 m clear of the avenue switches smoothly.
 */
export const ROAD_CLASS_PENALTY_METERS: Record<DrivableRoadClass, number> = {
  motorway: 0,
  trunk: 0,
  primary: 0,
  secondary: 3,
  tertiary: 6,
  minor: 16,
  service: 28,
};

export const STREET_SNAP_BASE_MAX_METERS = 50;
export const STREET_SNAP_WEAK_GPS_MAX_METERS = 65;
export const SERVICE_ROAD_MAX_METERS = 20;

export type GeoJsonFeatureLike = {
  id?: string | number;
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
};

export type RoadCandidate = {
  key: string;
  coordinates: [number, number][];
  roadClass: DrivableRoadClass;
  isRamp: boolean;
  isTunnel: boolean;
  oneway: -1 | 0 | 1;
  name: string | null;
  bbox: [minLng: number, minLat: number, maxLng: number, maxLat: number];
};

export type StreetSnapResult = {
  position: LatLng;
  roadBearing: number;
  roadClass: DrivableRoadClass;
  distanceMeters: number;
  score: number;
  name: string | null;
  key: string;
};

export type StreetSnapOptions = {
  travelHeading?: number | null;
  accuracy?: number | null;
  previous?: StreetSnapResult | null;
  maxDistanceMeters?: number;
};

export type RoadCandidateCache = {
  add(candidates: ReadonlyArray<RoadCandidate>, anchor: LatLng): void;
  values(): RoadCandidate[];
  clear(): void;
};

const DRIVABLE_CLASS_MAP: Record<string, DrivableRoadClass> = {
  motorway: 'motorway',
  trunk: 'trunk',
  primary: 'primary',
  secondary: 'secondary',
  tertiary: 'tertiary',
  minor: 'minor',
  street: 'minor',
  street_limited: 'minor',
  service: 'service',
};

function isMajorRoadClass(roadClass: DrivableRoadClass): boolean {
  return (
    roadClass === 'motorway' ||
    roadClass === 'trunk' ||
    roadClass === 'primary' ||
    roadClass === 'secondary' ||
    roadClass === 'tertiary'
  );
}

/** True when two positions are equal within floating-point tolerance (~1 cm). */
export function sameLatLng(a: LatLng | null, b: LatLng | null, eps = 1e-7): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return Math.abs(a.lat - b.lat) <= eps && Math.abs(a.lng - b.lng) <= eps;
}

/**
 * Converts a ground search radius in meters to screen pixels at `lat` and MapLibre 512 px tile `zoom`.
 */
export function searchRadiusPixels(
  lat: number,
  zoom: number,
  meters = STREET_SNAP_WEAK_GPS_MAX_METERS + 15,
): number {
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const metersPerPixel = (78271.516964 * cosLat) / Math.pow(2, zoom);
  return Math.max(32, Math.min(320, Math.ceil(meters / Math.max(0.05, metersPerPixel))));
}

function parseLineCoordinates(raw: unknown): [number, number][] {
  if (!Array.isArray(raw)) return [];
  const coords: [number, number][] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const lng = item[0];
    const lat = item[1];
    if (typeof lng === 'number' && Number.isFinite(lng) && typeof lat === 'number' && Number.isFinite(lat)) {
      coords.push([lng, lat]);
    }
  }
  return coords;
}

function computeBbox(coords: ReadonlyArray<[number, number]>): [number, number, number, number] {
  let minLng = coords[0]![0];
  let minLat = coords[0]![1];
  let maxLng = minLng;
  let maxLat = minLat;
  for (let i = 1; i < coords.length; i += 1) {
    const [lng, lat] = coords[i]!;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLng, minLat, maxLng, maxLat];
}

function extractName(props: Record<string, unknown> | null | undefined): string | null {
  if (!props) return null;
  for (const field of ['name', 'name_en', 'ref'] as const) {
    const value = props[field];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

/**
 * Extracts drivable `RoadCandidate` polylines from MapLibre GeoJSON / vector-tile features,
 * filtering out footpaths, cycleways, tracks, railways, and transit lines.
 */
export function extractRoadCandidates(features: ReadonlyArray<GeoJsonFeatureLike>): RoadCandidate[] {
  const result: RoadCandidate[] = [];

  for (const feature of features) {
    const props = feature.properties;
    const rawClass = typeof props?.class === 'string' ? props.class : '';
    const roadClass = DRIVABLE_CLASS_MAP[rawClass];
    if (!roadClass) continue;

    const geom = feature.geometry;
    if (!geom) continue;

    const lines: [number, number][][] = [];
    if (geom.type === 'LineString') {
      const parsed = parseLineCoordinates(geom.coordinates);
      if (parsed.length >= 2) lines.push(parsed);
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      for (const part of geom.coordinates) {
        const parsed = parseLineCoordinates(part);
        if (parsed.length >= 2) lines.push(parsed);
      }
    }
    if (lines.length === 0) continue;

    const isRamp = props?.ramp === 1 || props?.ramp === true;
    const isTunnel = props?.brunnel === 'tunnel';
    const oneway: -1 | 0 | 1 = props?.oneway === 1 ? 1 : props?.oneway === -1 ? -1 : 0;
    const name = extractName(props);

    for (const coordinates of lines) {
      const first = coordinates[0]!;
      const last = coordinates[coordinates.length - 1]!;
      const key =
        `${roadClass}:${isRamp ? 1 : 0}:${isTunnel ? 1 : 0}:${oneway}:${name ?? ''}:` +
        `${Math.round(first[0] * 1e5)},${Math.round(first[1] * 1e5)}:` +
        `${Math.round(last[0] * 1e5)},${Math.round(last[1] * 1e5)}:${coordinates.length}`;
      result.push({
        key,
        coordinates,
        roadClass,
        isRamp,
        isTunnel,
        oneway,
        name,
        bbox: computeBbox(coordinates),
      });
    }
  }

  return result;
}

/**
 * Bounded in-memory cache of nearby road polylines so camera pans or temporary tile redraws
 * never drop street snapping mid-trip.
 */
export function createRoadCandidateCache(maxEntries = 200, maxRadiusMeters = 1_500): RoadCandidateCache {
  const entries = new Map<string, RoadCandidate>();

  return {
    add(candidates, anchor) {
      for (const candidate of candidates) {
        entries.delete(candidate.key);
        entries.set(candidate.key, candidate);
      }

      for (const [key, candidate] of entries) {
        const centerLat = (candidate.bbox[1] + candidate.bbox[3]) / 2;
        const centerLng = (candidate.bbox[0] + candidate.bbox[2]) / 2;
        if (distanceMeters(anchor, { lat: centerLat, lng: centerLng }) > maxRadiusMeters) {
          entries.delete(key);
        }
      }

      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },

    values() {
      return Array.from(entries.values());
    },

    clear() {
      entries.clear();
    },
  };
}

function projectOntoPolyline(
  coords: ReadonlyArray<[number, number]>,
  point: LatLng,
): { seg: number; proj: [number, number]; dist: number } {
  let bestSeg = 0;
  let bestProj: [number, number] = coords[0]!;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < coords.length - 1; i += 1) {
    const [aLng, aLat] = coords[i]!;
    const [bLng, bLat] = coords[i + 1]!;
    const cosLat = Math.cos((((aLat + bLat) / 2) * Math.PI) / 180);
    const abX = (bLng - aLng) * cosLat;
    const abY = bLat - aLat;
    const apX = (point.lng - aLng) * cosLat;
    const apY = point.lat - aLat;
    const lenSq = abX * abX + abY * abY;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, (apX * abX + apY * abY) / lenSq)) : 0;
    const projLng = aLng + (bLng - aLng) * t;
    const projLat = aLat + (bLat - aLat) * t;
    const dist = distanceMeters(point, { lat: projLat, lng: projLng });
    if (dist < bestDist) {
      bestDist = dist;
      bestSeg = i;
      bestProj = [projLng, projLat];
    }
  }

  return { seg: bestSeg, proj: bestProj, dist: bestDist };
}

function segmentBearing(coords: ReadonlyArray<[number, number]>, seg: number): number | null {
  const a = coords[seg]!;
  const b = coords[seg + 1]!;
  const direct = bearingDegrees({ lat: a[1], lng: a[0] }, { lat: b[1], lng: b[0] }, 0.5);
  if (direct !== null) return direct;

  for (let offset = 1; offset < coords.length; offset += 1) {
    if (seg + 1 + offset < coords.length) {
      const next = coords[seg + 1 + offset]!;
      const forward = bearingDegrees({ lat: a[1], lng: a[0] }, { lat: next[1], lng: next[0] }, 0.5);
      if (forward !== null) return forward;
    }
    if (seg - offset >= 0) {
      const prev = coords[seg - offset]!;
      const backward = bearingDegrees({ lat: prev[1], lng: prev[0] }, { lat: b[1], lng: b[0] }, 0.5);
      if (backward !== null) return backward;
    }
  }

  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  return bearingDegrees({ lat: first[1], lng: first[0] }, { lat: last[1], lng: last[0] }, 0.5);
}

function axisAngleDiff(a: number, b: number): number {
  const d1 = Math.abs(shortestAngleDelta(a, b));
  const d2 = Math.abs(shortestAngleDelta(a, normalizeHeading(b + 180)));
  return Math.min(d1, d2);
}

function crossTrackMeters(point: LatLng, segStart: [number, number], segEnd: [number, number]): number {
  const cosLat = Math.cos((((segStart[1] + segEnd[1]) / 2) * Math.PI) / 180);
  const metersPerDegLat = 111_132;
  const metersPerDegLng = 111_320 * cosLat;
  const dx = (segEnd[0] - segStart[0]) * metersPerDegLng;
  const dy = (segEnd[1] - segStart[1]) * metersPerDegLat;
  const px = (point.lng - segStart[0]) * metersPerDegLng;
  const py = (point.lat - segStart[1]) * metersPerDegLat;
  const len = Math.hypot(dx, dy);
  if (len <= 0.1) return distanceMeters(point, { lat: segStart[1], lng: segStart[0] });
  return Math.abs(px * dy - py * dx) / len;
}

/**
 * Snaps `point` onto the best nearby drivable street segment, prioritizing avenidas y calles
 * principales (`motorway`, `trunk`, `primary`, `secondary`, `tertiary`) over minor/service roads,
 * aligning with travel heading and one-way carriageways, and applying street-continuity hysteresis
 * to avoid ping-ponging at intersections.
 */
export function snapToNearestRoad(
  candidates: ReadonlyArray<RoadCandidate>,
  point: LatLng | null,
  options: StreetSnapOptions = {},
): StreetSnapResult | null {
  if (!point || candidates.length === 0) return null;

  const accuracy =
    typeof options.accuracy === 'number' && Number.isFinite(options.accuracy) ? options.accuracy : null;
  const travelHeading =
    typeof options.travelHeading === 'number' && Number.isFinite(options.travelHeading)
      ? normalizeHeading(options.travelHeading)
      : null;
  const previous = options.previous ?? null;

  const maxDist =
    options.maxDistanceMeters ??
    (accuracy !== null && accuracy > 35
      ? Math.min(STREET_SNAP_WEAK_GPS_MAX_METERS, Math.max(STREET_SNAP_BASE_MAX_METERS, accuracy * 1.15))
      : STREET_SNAP_BASE_MAX_METERS);

  const latMargin = (maxDist + 20) / 111_000;
  const lngMargin = latMargin / Math.max(0.2, Math.cos((point.lat * Math.PI) / 180));
  const weakGps = accuracy !== null && accuracy >= 30;
  const prevNear = previous !== null && distanceMeters(previous.position, point) <= 80;

  let best: StreetSnapResult | null = null;

  for (const candidate of candidates) {
    if (candidate.coordinates.length < 2) continue;
    const [minLng, minLat, maxLng, maxLat] = candidate.bbox;
    if (
      point.lng < minLng - lngMargin ||
      point.lng > maxLng + lngMargin ||
      point.lat < minLat - latMargin ||
      point.lat > maxLat + latMargin
    ) {
      continue;
    }

    const { seg, proj, dist } = projectOntoPolyline(candidate.coordinates, point);
    if (dist > maxDist) continue;
    if (candidate.roadClass === 'service' && dist > SERVICE_ROAD_MAX_METERS) continue;

    const segBear = segmentBearing(candidate.coordinates, seg);
    let roadBearing = segBear ?? 0;
    if (candidate.oneway === -1) {
      roadBearing = segBear !== null ? normalizeHeading(segBear + 180) : 0;
    } else if (candidate.oneway === 0 && travelHeading !== null && segBear !== null) {
      const reverse = normalizeHeading(segBear + 180);
      roadBearing =
        Math.abs(shortestAngleDelta(travelHeading, segBear)) <= Math.abs(shortestAngleDelta(travelHeading, reverse))
          ? segBear
          : reverse;
    }

    const classPenalty =
      ROAD_CLASS_PENALTY_METERS[candidate.roadClass] +
      (weakGps ? (candidate.roadClass === 'minor' ? 4 : candidate.roadClass === 'service' ? 8 : 0) : 0);
    const rampPenalty = candidate.isRamp ? 6 : 0;
    const tunnelPenalty = candidate.isTunnel ? 5 : 0;

    let headingPenalty = 0;
    if (travelHeading !== null && segBear !== null) {
      if (candidate.oneway !== 0) {
        const dirDiff = Math.abs(shortestAngleDelta(travelHeading, roadBearing));
        headingPenalty = dirDiff <= 90 ? (dirDiff / 90) * 10 : 10 + ((dirDiff - 90) / 90) * 14;
      } else {
        const axisDiff = axisAngleDiff(travelHeading, segBear);
        headingPenalty = (axisDiff / 90) * 12;
      }
    }

    let continuityBonus = 0;
    if (prevNear && previous) {
      const sameName = candidate.name !== null && previous.name !== null && candidate.name === previous.name;
      const sameTier =
        candidate.roadClass === previous.roadClass ||
        (isMajorRoadClass(candidate.roadClass) && isMajorRoadClass(previous.roadClass));
      const matchesGeometry =
        sameTier &&
        axisAngleDiff(roadBearing, previous.roadBearing) <= 25 &&
        crossTrackMeters(previous.position, candidate.coordinates[seg]!, candidate.coordinates[seg + 1]!) <= 14;

      if (sameName || matchesGeometry) {
        continuityBonus = 10;
      }
    }

    const score = dist + classPenalty + rampPenalty + tunnelPenalty + headingPenalty - continuityBonus;
    if (!best || score < best.score || (score === best.score && dist < best.distanceMeters)) {
      best = {
        position: { lat: proj[1], lng: proj[0] },
        roadBearing,
        roadClass: candidate.roadClass,
        distanceMeters: dist,
        score,
        name: candidate.name,
        key: candidate.key,
      };
    }
  }

  return best;
}
