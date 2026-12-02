import { Map as MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { logoHeightForWidth, logoSvgHtml } from '../ui/logo';
import { colors, fonts } from '../ui/theme';
import { CLOSE_UP_ZOOM, framingFor, framingForMany } from './framing';
import { MapFrame } from './map-frame';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { formatDistance, nearestPassenger, type LatLng } from './proximity';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
const FIT_PADDING = { top: 64, bottom: 84, left: 40, right: 40 };
const GLIDE_MS = 1_800;
const PIN_WIDTH = 52;
const PIN_HEIGHT = logoHeightForWidth(PIN_WIDTH);

if (typeof window !== 'undefined') setWorkerUrl(new URL('/maplibre-gl-worker.mjs', window.location.origin).href);

function createDriverPin(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-label', 'Tu ubicación');
  el.style.width = `${PIN_WIDTH}px`;
  el.style.height = `${PIN_HEIGHT}px`;
  el.innerHTML = logoSvgHtml(PIN_WIDTH, colors.primary, colors.white);
  return el;
}

function createPassengerPin(name: string): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.setAttribute('aria-label', `Pasajero ${name}`);
  Object.assign(wrapper.style, {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    pointerEvents: 'none',
  });

  const label = document.createElement('div');
  label.textContent = name.split(' ')[0] ?? name;
  Object.assign(label.style, {
    background: colors.dark,
    color: colors.white,
    fontFamily: fonts.bold,
    fontSize: '11px',
    padding: '2px 7px',
    borderRadius: '999px',
    marginBottom: '3px',
    whiteSpace: 'nowrap',
    boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
  });

  const dot = document.createElement('div');
  Object.assign(dot.style, {
    width: '16px',
    height: '16px',
    borderRadius: '50%',
    background: colors.primary,
    border: `3px solid ${colors.white}`,
    boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
  });

  wrapper.appendChild(label);
  wrapper.appendChild(dot);
  return wrapper;
}

function cameraFor(
  map: MapLibreMap,
  driver: LatLng | null,
  passengers: ReadonlyArray<PassengerMarker>,
  focusMode: 'all' | 'nearest',
) {
  const nearest = focusMode === 'nearest' ? nearestPassenger(driver, passengers) : null;
  const framing = driver && nearest ? framingFor(driver, nearest.passenger) : framingForMany(driver, passengers);
  if (!framing) return null;
  if ('center' in framing) return { center: { lng: framing.center[0], lat: framing.center[1] }, zoom: framing.zoom };
  const [west, south, east, north] = framing.bounds;
  return (
    map.cameraForBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding: FIT_PADDING, maxZoom: CLOSE_UP_ZOOM },
    ) ?? { center: { lng: (west + east) / 2, lat: (south + north) / 2 }, zoom: CLOSE_UP_ZOOM }
  );
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function PassengersMap({ driverPosition, passengers, height = DEFAULT_MAP_HEIGHT }: PassengersMapProps) {
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const driverMarkerRef = useRef<Marker | null>(null);
  const passengerMarkersRef = useRef<Map<string, Marker>>(new Map());
  const passengersRef = useRef<PassengerMarker[]>(passengers);
  passengersRef.current = passengers;
  const shownRef = useRef<LatLng | null>(null);
  const frameRef = useRef<number | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<'all' | 'nearest'>('all');
  const [focusMode, setFocusMode] = useState<'all' | 'nearest'>('all');

  useEffect(() => {
    const container = containerRef.current as unknown as HTMLElement | null;
    if (!container) return;
    const map = new MapLibreMap({
      container,
      style: MAP_STYLE,
      center: [-66.9146, 10.5061],
      zoom: 15,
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
      for (const marker of passengerMarkersRef.current.values()) marker.remove();
      passengerMarkersRef.current.clear();
      map.remove();
      mapRef.current = null;
      driverMarkerRef.current = null;
      shownRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !driverPosition) return;
    const target = { lng: driverPosition.lng, lat: driverPosition.lat };

    if (!driverMarkerRef.current) {
      driverMarkerRef.current = new Marker({ element: createDriverPin(), anchor: 'bottom' }).setLngLat(target).addTo(map);
      shownRef.current = target;
      const cam = cameraFor(map, target, passengersRef.current, focusModeRef.current);
      if (cam) map.jumpTo(cam);
      return;
    }

    const from = shownRef.current ?? target;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    if (prefersReducedMotion()) {
      driverMarkerRef.current.setLngLat(target);
      shownRef.current = target;
      if (followRef.current) {
        const cam = cameraFor(map, target, passengersRef.current, focusModeRef.current);
        if (cam) map.jumpTo(cam);
      }
      return;
    }
    const startedAt = performance.now();
    const step = (time: number) => {
      const t = Math.min(1, (time - startedAt) / GLIDE_MS);
      const point = { lng: from.lng + (target.lng - from.lng) * t, lat: from.lat + (target.lat - from.lat) * t };
      driverMarkerRef.current?.setLngLat(point);
      shownRef.current = point;
      if (followRef.current) {
        const cam = cameraFor(map, point, passengersRef.current, focusModeRef.current);
        if (cam) map.jumpTo(cam);
      }
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [driverPosition]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const activeIds = new Set(passengers.map((p) => p.userId));
    for (const [id, marker] of passengerMarkersRef.current) {
      if (!activeIds.has(id)) {
        marker.remove();
        passengerMarkersRef.current.delete(id);
      }
    }
    for (const p of passengers) {
      const existing = passengerMarkersRef.current.get(p.userId);
      if (existing) {
        existing.setLngLat({ lng: p.lng, lat: p.lat });
      } else {
        const marker = new Marker({ element: createPassengerPin(p.name), anchor: 'bottom' })
          .setLngLat({ lng: p.lng, lat: p.lat })
          .addTo(map);
        passengerMarkersRef.current.set(p.userId, marker);
      }
    }
    if (followRef.current) {
      const cam = cameraFor(map, shownRef.current, passengers, focusModeRef.current);
      if (cam) map.jumpTo(cam);
    }
  }, [passengers]);

  function focusOn(mode: 'all' | 'nearest') {
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    const map = mapRef.current;
    if (!map) return;
    const cam = cameraFor(map, shownRef.current ?? driverPosition, passengersRef.current, mode);
    if (cam) map.easeTo({ ...cam, duration: 500 });
  }

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearest = nearestPassenger(driverPosition, passengers);

  return (
    <MapFrame near={false} height={height}>
      <View ref={containerRef} style={styles.fill} nativeID="passengers-map" />
      {!hasAnyPosition && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.overlayText}>Esperando ubicaciones…</Text>
        </View>
      )}
      {nearest ? (
        <View style={styles.controls}>
          <Pressable
            onPress={() => focusOn('nearest')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.nearestBtn, pressed && styles.btnPressed]}
          >
            <Text style={styles.nearestText}>
              {`Más cercano: ${nearest.passenger.name.split(' ')[0]} · ${formatDistance(nearest.distanceMeters)}`}
            </Text>
          </Pressable>
          {(focusMode === 'nearest' || !following) && passengers.length > 1 && (
            <Pressable
              onPress={() => focusOn('all')}
              accessibilityRole="button"
              style={({ pressed }) => [styles.recenter, pressed && styles.btnPressed]}
            >
              <Text style={styles.recenterText}>Ver todos</Text>
            </Pressable>
          )}
        </View>
      ) : (
        hasAnyPosition &&
        !following && (
          <Pressable onPress={() => focusOn('all')} accessibilityRole="button" style={[styles.recenter, styles.recenterSolo]}>
            <Text style={styles.recenterText}>Centrar mapa</Text>
          </Pressable>
        )
      )}
    </MapFrame>
  );
}

const styles = StyleSheet.create({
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
  controls: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  nearestBtn: {
    backgroundColor: colors.primary,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 16,
    boxShadow: '0px 2px 8px rgba(0, 0, 0, 0.25)',
  },
  nearestText: { fontFamily: fonts.bold, fontSize: 13, color: colors.white },
  btnPressed: { opacity: 0.85 },
  recenter: {
    backgroundColor: colors.dark,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 14,
    boxShadow: '0px 2px 8px rgba(0, 0, 0, 0.25)',
  },
  recenterSolo: { position: 'absolute', bottom: 12, alignSelf: 'center' },
  recenterText: { fontFamily: fonts.regular, fontSize: 13, color: colors.background },
});
