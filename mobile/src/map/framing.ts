import { distanceMeters, type LatLng } from './proximity.ts';

/** Zoom used when only the driver is on the map. */
export const DRIVER_ZOOM = 15;
/** Street level: used instead of fitting bounds when driver and passenger are almost together. */
export const CLOSE_UP_ZOOM = 17;
/** Close turn-by-turn navigation zoom when the compass is locked to the route (Google Maps GPS feel). */
export const NAV_ZOOM = 18.2;
/** Below this distance, fitting bounds would zoom in absurdly far, so we center at CLOSE_UP_ZOOM. */
const CLOSE_UP_METERS = 120;
/** Vertical clearance above the bottom controls so the driver pointer sits lower-center with road ahead. */
const NAV_POINTER_BOTTOM_CLEARANCE = 110;
const NAV_MIN_OPEN_BAND = 80;

type LngLat = [lng: number, lat: number];
export type Framing = { center: LngLat; zoom: number } | { bounds: [west: number, south: number, east: number, north: number] };
export type FitPadding = { top: number; bottom: number; left: number; right: number };

const SELECTED_TOP_CLEARANCE = 44;
const SELECTED_BOTTOM_CLEARANCE = 20;
const SELECTED_HORIZONTAL_PADDING = 56;

const ALL_TOP_CLEARANCE = 24;
const ALL_BOTTOM_CLEARANCE = 12;
const ALL_HORIZONTAL_PADDING = 36;

const MIN_SAFE_HEIGHT_RATIO = 0.36;
const MIN_SAFE_WIDTH_RATIO = 0.5;

/**
 * Computes MapLibre viewport padding that keeps framed coordinates clear of the top and bottom UI
 * overlays without shrinking the usable viewport too much.
 * - `'selected'` uses extra clearance so the driver and active passenger sit comfortably in the
 *   central safe area with room for pills/pointer.
 * - `'all'` uses tighter margins so the general overview isn't zoomed unnecessarily far out.
 */
export function safeViewportPadding(params: {
  mapWidth: number;
  mapHeight: number;
  topOverlayHeight: number;
  bottomOverlayHeight: number;
  mode?: 'all' | 'selected';
}): FitPadding {
  const { mapWidth, mapHeight, topOverlayHeight, bottomOverlayHeight, mode = 'selected' } = params;
  const topClearance = mode === 'all' ? ALL_TOP_CLEARANCE : SELECTED_TOP_CLEARANCE;
  const bottomClearance = mode === 'all' ? ALL_BOTTOM_CLEARANCE : SELECTED_BOTTOM_CLEARANCE;
  const baseHorizontal = mode === 'all' ? ALL_HORIZONTAL_PADDING : SELECTED_HORIZONTAL_PADDING;

  let top = Math.round(topOverlayHeight + topClearance);
  let bottom = Math.round(bottomOverlayHeight + bottomClearance);
  let horizontal = baseHorizontal;

  if (mapHeight > 0) {
    const maxVertical = Math.max(0, Math.round(mapHeight * (1 - MIN_SAFE_HEIGHT_RATIO)));
    const totalVertical = top + bottom;
    if (totalVertical > maxVertical && totalVertical > 0) {
      const scale = maxVertical / totalVertical;
      top = Math.floor(top * scale);
      bottom = Math.floor(bottom * scale);
    }
  }

  if (mapWidth > 0) {
    const maxHorizontal = Math.max(0, Math.floor((mapWidth * (1 - MIN_SAFE_WIDTH_RATIO)) / 2));
    horizontal = Math.min(horizontal, maxHorizontal);
  }

  return { top, bottom, left: horizontal, right: horizontal };
}

/**
 * Computes MapLibre viewport padding for compass-locked navigation mode: anchors the driver
 * pointer in the lower third (just above the bottom action bar) so the route stretches straight
 * ahead up the screen.
 */
export function navigationPadding(params: { mapHeight: number; bottomOverlayHeight: number }): FitPadding {
  const { mapHeight, bottomOverlayHeight } = params;
  if (mapHeight <= 0) {
    return { top: 260, bottom: Math.round(bottomOverlayHeight), left: 0, right: 0 };
  }
  const bottom = Math.max(0, Math.min(Math.round(bottomOverlayHeight), Math.max(0, Math.floor(mapHeight - NAV_MIN_OPEN_BAND))));
  // MapLibre places `center` at Y = (mapHeight + top - bottom) / 2.
  // Solve for `top` so the driver sits `NAV_POINTER_BOTTOM_CLEARANCE` px above the bottom controls.
  const targetY = mapHeight - bottom - NAV_POINTER_BOTTOM_CLEARANCE;
  const maxTop = Math.max(0, Math.floor(mapHeight - bottom - NAV_MIN_OPEN_BAND));
  const rawTop = Math.round(2 * targetY - mapHeight + bottom);
  const top = Math.max(0, Math.min(maxTop, rawTop));
  return { top, bottom, left: 0, right: 0 };
}

/**
 * Camera that keeps both the driver and the passenger in view (zooming in as the driver gets
 * closer). With no passenger position, it simply centers on the driver. Pure, so native maps
 * (whose fitBounds has no maxZoom) get the same framing rules as the web map.
 */
export function framingFor(driver: LatLng, self: LatLng | null): Framing {
  if (!self) return { center: [driver.lng, driver.lat], zoom: DRIVER_ZOOM };
  if (distanceMeters(driver, self) < CLOSE_UP_METERS) {
    return { center: [(driver.lng + self.lng) / 2, (driver.lat + self.lat) / 2], zoom: CLOSE_UP_ZOOM };
  }
  return {
    bounds: [
      Math.min(driver.lng, self.lng),
      Math.min(driver.lat, self.lat),
      Math.max(driver.lng, self.lng),
      Math.max(driver.lat, self.lat),
    ],
  };
}

/**
 * Camera that keeps the driver and all waiting passengers in view. Returns null when no
 * positions are known yet so the caller can keep its default viewport.
 */
export function framingForMany(driver: LatLng | null, passengers: ReadonlyArray<LatLng>): Framing | null {
  const points = driver ? [driver, ...passengers] : [...passengers];
  if (points.length === 0) return null;
  if (points.length === 1) return { center: [points[0]!.lng, points[0]!.lat], zoom: DRIVER_ZOOM };

  let west = points[0]!.lng;
  let east = points[0]!.lng;
  let south = points[0]!.lat;
  let north = points[0]!.lat;
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i]!;
    if (p.lng < west) west = p.lng;
    if (p.lng > east) east = p.lng;
    if (p.lat < south) south = p.lat;
    if (p.lat > north) north = p.lat;
  }

  if (distanceMeters({ lat: south, lng: west }, { lat: north, lng: east }) < CLOSE_UP_METERS) {
    return { center: [(west + east) / 2, (south + north) / 2], zoom: CLOSE_UP_ZOOM };
  }
  return { bounds: [west, south, east, north] };
}

function mercatorY(lat: number): number {
  const clamped = Math.max(-85.051129, Math.min(85.051129, lat));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

/**
 * Pure Web Mercator fit-bounds calculation for MapLibre (512 px base tile).
 * Unlike `map.cameraForBounds`, this never depends on the map's previous padding or bearing,
 * so transitioning out of compass-locked navigation zooms out in a single smooth animation.
 */
export function fitBoundsCamera(params: {
  bounds: [west: number, south: number, east: number, north: number];
  width: number;
  height: number;
  padding: FitPadding;
  maxZoom?: number;
}): { center: { lng: number; lat: number }; zoom: number } {
  const { bounds, width, height, padding, maxZoom = CLOSE_UP_ZOOM } = params;
  const [west, south, east, north] = bounds;
  const center = { lng: (west + east) / 2, lat: (south + north) / 2 };
  const availW = Math.max(80, width - padding.left - padding.right);
  const availH = Math.max(80, height - padding.top - padding.bottom);
  const lngFrac = Math.abs(east - west) / 360;
  const latFrac = Math.abs(mercatorY(north) - mercatorY(south)) / (2 * Math.PI);
  const zoomX = lngFrac > 1e-9 ? Math.log2(availW / (512 * lngFrac)) : maxZoom;
  const zoomY = latFrac > 1e-9 ? Math.log2(availH / (512 * latFrac)) : maxZoom;
  const zoom = Math.max(2, Math.min(maxZoom, zoomX, zoomY));
  return { center, zoom };
}
