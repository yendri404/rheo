import { Map as MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { DriverPosition } from '../realtime/use-driver-location';
import { colors, fonts } from '../ui/theme';
import { driverPointerHeightForWidth, driverPointerOffset, driverPointerSvgHtml } from './driver-pointer';
import { MapFrame } from './map-frame';
import type { LatLng } from './proximity';

export type DriverMapProps = {
  position: DriverPosition | null;
  stale: boolean;
  /** The driver is within ~200 m of the passenger: the border turns yellow. */
  near: boolean;
  /** The passenger's own position, shown as a small dot. Never leaves the device. */
  self: LatLng | null;
  height?: number | 'fill';
};

/** Free vector tiles, no API key (https://openfreemap.org). */
const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const ZOOM = 15;
const MAP_HEIGHT = 320;
/** Never zoom in further than this when framing driver + passenger (they may be a few meters apart). */
const MAX_FIT_ZOOM = 17;
/** Pixels around the framed markers; the driver pointer sits ~82px above its tip, the attribution ~50px at the bottom. */
const FIT_PADDING = { top: 96, bottom: 84, left: 40, right: 40 };

// Metro does not emit MapLibre's worker, so it is served from public/ (see scripts/sync-maplibre-worker.mjs).
if (typeof window !== 'undefined') setWorkerUrl(new URL('/maplibre-gl-worker.mjs', window.location.origin).href);

/** Glide time between two GPS fixes; close to the driver's send interval so the pin never stops. */
const GLIDE_MS = 1_800;

/** Driver GPS pointer (`pointer.svg`): exact triangle tip sits on the geographic point. */
const PIN_WIDTH = 46;
const PIN_HEIGHT = driverPointerHeightForWidth(PIN_WIDTH);
const PIN_OFFSET = driverPointerOffset(PIN_WIDTH);

/** Driver GPS pointer pin. Source artwork: `mobile/assets/pointer.svg`. */
function createPin(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-label', 'Ubicación del chofer');
  el.style.width = `${PIN_WIDTH}px`;
  el.style.height = `${PIN_HEIGHT}px`;
  el.style.transition = 'opacity 300ms';
  el.innerHTML = driverPointerSvgHtml(PIN_WIDTH);
  return el;
}

/** The passenger's own position: a small dark dot with a white ring. */
function createSelfDot(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-label', 'Tu ubicación');
  Object.assign(el.style, {
    width: '16px',
    height: '16px',
    borderRadius: '50%',
    background: colors.dark,
    border: `3px solid ${colors.white}`,
    boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
  });
  return el;
}

/**
 * Camera that keeps both the driver and the passenger in view (zooming in as the driver gets
 * closer). With no passenger position, it simply centers on the driver.
 */
function cameraFor(map: MapLibreMap, driver: LatLng, self: LatLng | null) {
  if (!self) return { center: driver, zoom: ZOOM };
  const bounds: [[number, number], [number, number]] = [
    [Math.min(driver.lng, self.lng), Math.min(driver.lat, self.lat)],
    [Math.max(driver.lng, self.lng), Math.max(driver.lat, self.lat)],
  ];
  // Extra bottom room: the attribution box sits there and must not cover either marker.
  return map.cameraForBounds(bounds, { padding: FIT_PADDING, maxZoom: MAX_FIT_ZOOM }) ?? { center: driver, zoom: ZOOM };
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function DriverMap({ position, stale, near, self, height = MAP_HEIGHT }: DriverMapProps) {
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const selfRef = useRef<Marker | null>(null);
  // Latest passenger position, read by the glide animation without re-creating it.
  const selfPositionRef = useRef<LatLng | null>(null);
  const shownRef = useRef<{ lng: number; lat: number } | null>(null);
  const frameRef = useRef<number | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);

  // Create the map once.
  useEffect(() => {
    // On web a View renders a DOM element, which is what MapLibre mounts into.
    const container = containerRef.current as unknown as HTMLElement | null;
    if (!container) return;
    const map = new MapLibreMap({
      container,
      style: MAP_STYLE,
      center: [-66.9146, 10.5061],
      zoom: ZOOM,
      // Keep a flat top-down map: no tilt, no rotate (OpenFreeMap liberty ships fill-extrusion buildings).
      pitch: 0,
      maxPitch: 0,
      dragRotate: false,
      attributionControl: { compact: true },
    });
    map.touchPitch.disable();
    map.on('style.load', () => {
      for (const layer of map.getStyle().layers ?? []) {
        if (layer.type === 'fill-extrusion') map.setLayoutProperty(layer.id, 'visibility', 'none');
      }
    });
    map.on('dragstart', () => {
      followRef.current = false;
      setFollowing(false);
    });
    mapRef.current = map;
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      selfRef.current = null;
      shownRef.current = null;
    };
  }, []);

  // Move the pin: glide from where it is to the new fix.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !position) return;
    const target = { lng: position.lng, lat: position.lat };

    if (!markerRef.current) {
      markerRef.current = new Marker({ element: createPin(), anchor: 'bottom', offset: PIN_OFFSET })
        .setLngLat(target)
        .addTo(map);
      shownRef.current = target;
      map.jumpTo(cameraFor(map, target, selfPositionRef.current));
      return;
    }

    const from = shownRef.current ?? target;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    if (prefersReducedMotion()) {
      markerRef.current.setLngLat(target);
      shownRef.current = target;
      if (followRef.current) map.jumpTo(cameraFor(map, target, selfPositionRef.current));
      return;
    }
    const startedAt = performance.now();
    const step = (time: number) => {
      const t = Math.min(1, (time - startedAt) / GLIDE_MS);
      const point = { lng: from.lng + (target.lng - from.lng) * t, lat: from.lat + (target.lat - from.lat) * t };
      markerRef.current?.setLngLat(point);
      shownRef.current = point;
      if (followRef.current) map.jumpTo(cameraFor(map, point, selfPositionRef.current));
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [position]);

  selfPositionRef.current = self;

  // The passenger's own dot.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!self) {
      selfRef.current?.remove();
      selfRef.current = null;
      return;
    }
    if (!selfRef.current) selfRef.current = new Marker({ element: createSelfDot() }).setLngLat(self).addTo(map);
    else selfRef.current.setLngLat(self);
    // Re-frame now too: the driver may be standing still between two fixes.
    if (followRef.current && shownRef.current) map.jumpTo(cameraFor(map, shownRef.current, self));
  }, [self]);

  // Dim the pin when the location is outdated.
  useEffect(() => {
    const el = markerRef.current?.getElement();
    if (el) el.style.opacity = stale ? '0.45' : '1';
  }, [stale, position]);

  function recenter() {
    followRef.current = true;
    setFollowing(true);
    const map = mapRef.current;
    if (map && shownRef.current) map.easeTo({ ...cameraFor(map, shownRef.current, selfPositionRef.current), duration: 500 });
  }

  return (
    <MapFrame near={near} height={height}>
      <View ref={containerRef} style={styles.fill} nativeID="driver-map" />
      {!position && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.overlayText}>Esperando la ubicación del chofer…</Text>
        </View>
      )}
      {stale && (
        <View style={styles.badge} pointerEvents="none">
          <Text style={styles.badgeText}>Ubicación desactualizada</Text>
        </View>
      )}
      {position && !following && (
        <Pressable onPress={recenter} accessibilityRole="button" style={styles.recenter}>
          <Text style={styles.recenterText}>{self ? 'Ver al chofer y a mí' : 'Centrar en el chofer'}</Text>
        </Pressable>
      )}
    </MapFrame>
  );
}

const styles = StyleSheet.create({
  // flex, not absolute fill: MapLibre's CSS forces `position: relative` on its container, which would
  // cancel absolute positioning and collapse the map to 0px high.
  fill: { flex: 1 },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(234, 240, 241, 0.75)',
  },
  overlayText: { fontFamily: fonts.bold, fontSize: 15, color: colors.dark },
  badge: {
    position: 'absolute',
    top: 10,
    left: 10,
    backgroundColor: colors.accent,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  badgeText: { fontFamily: fonts.bold, fontSize: 12, color: colors.dark },
  recenter: {
    position: 'absolute',
    bottom: 12,
    alignSelf: 'center',
    backgroundColor: colors.dark,
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  recenterText: { fontFamily: fonts.regular, fontSize: 13, color: colors.background },
});
