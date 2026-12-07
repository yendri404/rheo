import { Map as MapLibreMap, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { bearingDegrees } from '../location/heading';
import { useSmoothedAngle } from '../location/use-smoothed-heading';
import type { DriverPosition } from '../realtime/use-driver-location';
import { colors, fonts } from '../ui/theme';
import { registerWebMarkerImages } from './load-marker-images.web';
import { MapFrame } from './map-frame';
import {
  DRIVER_ICON_SIZE_EXPRESSION,
  EMPTY_FEATURE_COLLECTION,
  MARKER_IMAGE_IDS,
  PASSENGER_ICON_SIZE_EXPRESSION,
  singlePointGeoJson,
} from './map-markers';
import type { LatLng } from './proximity';

export type DriverMapProps = {
  position: DriverPosition | null;
  stale: boolean;
  /** The driver is within ~200 m of the passenger: the border turns yellow. */
  near: boolean;
  /** The passenger's own position, shown as the passenger marker. */
  self: LatLng | null;
  /** Live compass/gyro heading of the passenger in degrees clockwise from North, or null if unavailable. */
  selfHeading?: number | null;
  height?: number | 'fill';
};

/** Free vector tiles, no API key (https://openfreemap.org). */
const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const ZOOM = 15;
const MAP_HEIGHT = 320;
/** Never zoom in further than this when framing driver + passenger (they may be a few meters apart). */
const MAX_FIT_ZOOM = 17;
/** Pixels around the framed markers; extra bottom room for the attribution box. */
const FIT_PADDING = { top: 64, bottom: 84, left: 44, right: 44 };

// Metro does not emit MapLibre's worker, so it is served from public/ (see scripts/sync-maplibre-worker.mjs).
if (typeof window !== 'undefined') setWorkerUrl(new URL('/maplibre-gl-worker.mjs', window.location.origin).href);

/** Glide time between two GPS fixes; close to the driver's send interval so the pin never stops. */
const GLIDE_MS = 1_800;

const SELF_SOURCE_ID = 'self-source';
const SELF_LAYER_ID = 'self-icon';
const DRIVER_SOURCE_ID = 'driver-source';
const DRIVER_LAYER_ID = 'driver-icon';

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

export function DriverMap({ position, stale, near, self, selfHeading = null, height = MAP_HEIGHT }: DriverMapProps) {
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const selfPositionRef = useRef<LatLng | null>(null);
  const selfHeadingRef = useRef<number | null>(selfHeading);
  selfHeadingRef.current = selfHeading;
  const selfGeoJsonRef = useRef<GeoJSON.FeatureCollection<GeoJSON.Point>>(EMPTY_FEATURE_COLLECTION);
  const driverGeoJsonRef = useRef<GeoJSON.FeatureCollection<GeoJSON.Point>>(EMPTY_FEATURE_COLLECTION);
  const staleRef = useRef(stale);
  staleRef.current = stale;
  const shownRef = useRef<LatLng | null>(null);
  const [targetDriverHeading, setTargetDriverHeading] = useState<number>(0);
  const smoothDriverHeading = useSmoothedAngle(targetDriverHeading, 450, prefersReducedMotion()) ?? 0;
  const driverHeadingRef = useRef<number>(smoothDriverHeading);
  driverHeadingRef.current = smoothDriverHeading;
  const frameRef = useRef<number | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);

  function syncDriverSource(map: MapLibreMap | null, point: LatLng | null) {
    const fc = singlePointGeoJson(point, {});
    driverGeoJsonRef.current = fc;
    const source = map?.getSource(DRIVER_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(fc);
  }

  // Create the map once with GPU symbol layers (zero pan delay, native rotation & zoom scaling).
  useEffect(() => {
    const container = containerRef.current as unknown as HTMLElement | null;
    if (!container) return;
    const map = new MapLibreMap({
      container,
      style: MAP_STYLE,
      center: [-66.9146, 10.5061],
      zoom: ZOOM,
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
      registerWebMarkerImages(map);

      if (!map.getSource(SELF_SOURCE_ID)) {
        map.addSource(SELF_SOURCE_ID, { type: 'geojson', data: selfGeoJsonRef.current });
        map.addLayer({
          id: SELF_LAYER_ID,
          type: 'symbol',
          source: SELF_SOURCE_ID,
          layout: {
            'icon-image': [
              'case',
              ['==', ['get', 'hasHeading'], true],
              MARKER_IMAGE_IDS.passenger,
              MARKER_IMAGE_IDS.passengerDot,
            ],
            'icon-size': PASSENGER_ICON_SIZE_EXPRESSION as unknown as number,
            'icon-rotate': selfHeadingRef.current ?? 0,
            'icon-rotation-alignment': 'map',
            'icon-pitch-alignment': 'map',
            'icon-anchor': 'center',
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          },
        });
      }

      if (!map.getSource(DRIVER_SOURCE_ID)) {
        map.addSource(DRIVER_SOURCE_ID, { type: 'geojson', data: driverGeoJsonRef.current });
        map.addLayer({
          id: DRIVER_LAYER_ID,
          type: 'symbol',
          source: DRIVER_SOURCE_ID,
          layout: {
            'icon-image': MARKER_IMAGE_IDS.driver,
            'icon-size': DRIVER_ICON_SIZE_EXPRESSION as unknown as number,
            'icon-rotate': driverHeadingRef.current,
            'icon-rotation-alignment': 'map',
            'icon-pitch-alignment': 'map',
            'icon-anchor': 'center',
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          },
          paint: {
            'icon-opacity': staleRef.current ? 0.45 : 1,
          },
        });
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
      shownRef.current = null;
    };
  }, []);

  // Glide the driver marker to each new fix.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !position) return;
    const target: LatLng = { lng: position.lng, lat: position.lat };
    const from = shownRef.current;

    if (typeof position.heading === 'number' && Number.isFinite(position.heading)) {
      setTargetDriverHeading(position.heading);
    } else if (from) {
      const movedBearing = bearingDegrees(from, target);
      if (movedBearing !== null) setTargetDriverHeading(movedBearing);
    }

    if (!from) {
      shownRef.current = target;
      syncDriverSource(map, target);
      map.jumpTo(cameraFor(map, target, selfPositionRef.current));
      return;
    }

    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    if (prefersReducedMotion()) {
      shownRef.current = target;
      syncDriverSource(map, target);
      if (followRef.current) map.jumpTo(cameraFor(map, target, selfPositionRef.current));
      return;
    }
    const startedAt = performance.now();
    const step = (time: number) => {
      const t = Math.min(1, (time - startedAt) / GLIDE_MS);
      const point: LatLng = { lng: from.lng + (target.lng - from.lng) * t, lat: from.lat + (target.lat - from.lat) * t };
      shownRef.current = point;
      syncDriverSource(map, point);
      if (followRef.current) map.jumpTo(cameraFor(map, point, selfPositionRef.current));
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [position]);

  // Rotate the driver icon directly via layout property (zero GeoJSON Web Worker round-trip).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer(DRIVER_LAYER_ID)) return;
    map.setLayoutProperty(DRIVER_LAYER_ID, 'icon-rotate', smoothDriverHeading);
  }, [smoothDriverHeading]);

  selfPositionRef.current = self;

  const hasSelfHeading = selfHeading !== null;

  // Update the passenger's GeoJSON only when position or cone visibility changes (not on every rotation frame).
  useEffect(() => {
    const fc = singlePointGeoJson(self, { hasHeading: hasSelfHeading });
    selfGeoJsonRef.current = fc;
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource(SELF_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(fc);
  }, [self, hasSelfHeading]);

  // Rotate the passenger's own cone directly on the GPU at 60 fps (zero GeoJSON re-tiling).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || selfHeading === null || !map.getLayer(SELF_LAYER_ID)) return;
    map.setLayoutProperty(SELF_LAYER_ID, 'icon-rotate', selfHeading);
  }, [selfHeading]);

  // Re-frame when the passenger moves (not on every compass turn).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !self) return;
    if (followRef.current && shownRef.current) map.jumpTo(cameraFor(map, shownRef.current, self));
  }, [self]);

  // Dim the driver icon when the location is outdated.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer(DRIVER_LAYER_ID)) return;
    map.setPaintProperty(DRIVER_LAYER_ID, 'icon-opacity', stale ? 0.45 : 1);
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
