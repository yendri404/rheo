import { normalizeHeading, shortestAngleDelta } from '../location/heading.ts';
import type { FitPadding } from './framing.ts';
import type { LatLng } from './proximity.ts';

export type CameraPose = {
  center: LatLng;
  zoom: number;
  bearing: number;
  padding: FitPadding;
};

export type LinearGlide = {
  from: LatLng;
  target: LatLng;
  startedAt: number;
  durationMs: number;
};

export type CameraTransitionState = {
  start: CameraPose;
  startedAt: number;
  durationMs: number;
  lastTargetBearing: number;
  unwrappedTargetBearing: number;
};

const MAX_MERCATOR_LAT = 85.051129;

function latToMercatorY(lat: number): number {
  const clamped = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function mercatorYToLat(y: number): number {
  return (Math.atan(Math.sinh(y)) * 180) / Math.PI;
}

/**
 * Standard CSS `ease` / MapLibre default easing curve: cubic-bezier(0.25, 0.1, 0.25, 1.0).
 */
export function cubicEase(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  // Control points: P1 = (0.25, 0.1), P2 = (0.25, 1.0).
  // x(t) = 3*(1-t)^2*t*0.25 + 3*(1-t)*t^2*0.25 + t^3 = 0.75*t*(1 - t) + t^3
  // y(t) = 3*(1-t)^2*t*0.1  + 3*(1-t)*t^2*1.0  + t^3
  let lo = 0;
  let hi = 1;
  let t = u;
  for (let i = 0; i < 8; i += 1) {
    const inv = 1 - t;
    const x = 0.75 * t * inv + t * t * t;
    const dx = 0.75 * (1 - 2 * t) + 3 * t * t;
    const err = x - u;
    if (Math.abs(err) < 1e-6) break;
    if (err > 0) hi = t;
    else lo = t;
    if (Math.abs(dx) > 1e-6) {
      const next = t - err / dx;
      t = next > lo && next < hi ? next : (lo + hi) * 0.5;
    } else {
      t = (lo + hi) * 0.5;
    }
  }
  const inv = 1 - t;
  return 0.3 * inv * inv * t + 3 * inv * t * t + t * t * t;
}

/**
 * Matches MapLibre GL JS `MercatorCameraMotions.easeTo` center interpolation speedup so
 * zooming into a point pans early while zoomed out instead of sliding across the viewport at the end.
 */
export function zoomCompensatedCenterFactor(startZoom: number, endZoom: number, easedProgress: number): number {
  if (easedProgress <= 0) return 0;
  if (easedProgress >= 1) return 1;
  const deltaZoom = endZoom - startZoom;
  if (Math.abs(deltaZoom) < 1e-6) return easedProgress;
  const finalScale = Math.pow(2, deltaZoom);
  const base = deltaZoom > 0 ? Math.min(2, finalScale) : Math.max(0.5, finalScale);
  return easedProgress * Math.pow(base, 1 - easedProgress);
}

/** Interpolates between two coordinates in Web Mercator space. */
export function interpolateMercatorCenter(from: LatLng, to: LatLng, factor: number): LatLng {
  if (factor <= 0) return { lng: from.lng, lat: from.lat };
  if (factor >= 1) return { lng: to.lng, lat: to.lat };
  const lng = from.lng + (to.lng - from.lng) * factor;
  const y0 = latToMercatorY(from.lat);
  const y1 = latToMercatorY(to.lat);
  const lat = mercatorYToLat(y0 + (y1 - y0) * factor);
  return { lng, lat };
}

/**
 * Predicts where a linearly gliding driver marker will be at `atTimeMs`.
 * Used by native MapLibre `easeTo` animations so zooming into compass mode lands directly
 * on the moving driver rather than where the driver was when the button was pressed.
 */
export function predictGlidePosition(
  glide: LinearGlide | null,
  atTimeMs: number,
  fallback: LatLng | null,
): LatLng | null {
  if (!glide) return fallback;
  if (glide.durationMs <= 0) return { lat: glide.target.lat, lng: glide.target.lng };
  const t = Math.min(1, Math.max(0, (atTimeMs - glide.startedAt) / glide.durationMs));
  return {
    lat: glide.from.lat + (glide.target.lat - glide.from.lat) * t,
    lng: glide.from.lng + (glide.target.lng - glide.from.lng) * t,
  };
}

export function createCameraTransition(
  start: CameraPose,
  initialTarget: CameraPose,
  startedAt: number,
  durationMs: number,
): CameraTransitionState {
  const startBearing = normalizeHeading(start.bearing);
  const targetBearing = normalizeHeading(initialTarget.bearing);
  return {
    start: {
      center: { lng: start.center.lng, lat: start.center.lat },
      zoom: start.zoom,
      bearing: startBearing,
      padding: { ...start.padding },
    },
    startedAt,
    durationMs,
    lastTargetBearing: targetBearing,
    unwrappedTargetBearing: startBearing + shortestAngleDelta(startBearing, targetBearing),
  };
}

/**
 * Advances a moving-target camera transition to `nowMs`.
 * Continuously re-targets `liveTarget` (moving driver position + live heading) on every frame
 * so the camera eases smoothly into the driver's live pose with zero jump when the transition finishes.
 */
export function stepCameraTransition(
  state: CameraTransitionState,
  liveTarget: CameraPose,
  nowMs: number,
): { pose: CameraPose; done: boolean } {
  const targetBearing = normalizeHeading(liveTarget.bearing);
  const targetDelta = shortestAngleDelta(state.lastTargetBearing, targetBearing);
  state.lastTargetBearing = targetBearing;
  state.unwrappedTargetBearing += targetDelta;

  const rawProgress = state.durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (nowMs - state.startedAt) / state.durationMs));
  if (rawProgress >= 1) {
    return {
      pose: {
        center: { lng: liveTarget.center.lng, lat: liveTarget.center.lat },
        zoom: liveTarget.zoom,
        bearing: targetBearing,
        padding: { ...liveTarget.padding },
      },
      done: true,
    };
  }

  const k = cubicEase(rawProgress);
  const centerFactor = zoomCompensatedCenterFactor(state.start.zoom, liveTarget.zoom, k);
  const center = interpolateMercatorCenter(state.start.center, liveTarget.center, centerFactor);
  const zoom = state.start.zoom + (liveTarget.zoom - state.start.zoom) * k;
  const bearing = normalizeHeading(
    state.start.bearing + (state.unwrappedTargetBearing - state.start.bearing) * k,
  );
  const padding: FitPadding = {
    top: state.start.padding.top + (liveTarget.padding.top - state.start.padding.top) * k,
    bottom: state.start.padding.bottom + (liveTarget.padding.bottom - state.start.padding.bottom) * k,
    left: state.start.padding.left + (liveTarget.padding.left - state.start.padding.left) * k,
    right: state.start.padding.right + (liveTarget.padding.right - state.start.padding.right) * k,
  };

  return { pose: { center, zoom, bearing, padding }, done: false };
}
