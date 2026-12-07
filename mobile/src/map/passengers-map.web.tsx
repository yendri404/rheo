import { Map as MapLibreMap, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts } from '../ui/theme';
import { driverPointerHeightForWidth, driverPointerOffset, driverPointerSvgHtml } from './driver-pointer';
import { formatDuration, routeToGeoJson, trimRouteToDriver } from './driving-route';
import { CLOSE_UP_ZOOM, framingFor, framingForMany } from './framing';
import { MapFrame } from './map-frame';
import { buildPassengerLabels } from './passenger-label';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { distanceMeters, formatDistance, nearestPassenger, type LatLng } from './proximity';
import { useDrivingRoute } from './use-driving-route';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
// Extra horizontal & top room so large passenger name pills stay inside the viewport.
const FIT_PADDING = { top: 88, bottom: 96, left: 68, right: 68 };
const GLIDE_MS = 1_800;
const PIN_WIDTH = 42;
const PIN_HEIGHT = driverPointerHeightForWidth(PIN_WIDTH);
const PIN_OFFSET = driverPointerOffset(PIN_WIDTH);

type FocusMode = { kind: 'all' } | { kind: 'nearest' } | { kind: 'passenger'; userId: string };

type PassengerPinStyle = {
  label: string;
  fullName: string;
  isNearest: boolean;
  isFocused: boolean;
  distanceText: string | null;
};

type ManagedPassengerMarker = {
  marker: Marker;
  update: (state: PassengerPinStyle) => void;
};

if (typeof window !== 'undefined') setWorkerUrl(new URL('/maplibre-gl-worker.mjs', window.location.origin).href);

function createDriverPin(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-label', 'Tu ubicación');
  el.style.width = `${PIN_WIDTH}px`;
  el.style.height = `${PIN_HEIGHT}px`;
  el.style.zIndex = '20';
  el.style.pointerEvents = 'none';
  el.innerHTML = driverPointerSvgHtml(PIN_WIDTH);
  return el;
}

function createPassengerPin(onSelect: () => void): { element: HTMLElement; update: (state: PassengerPinStyle) => void } {
  const wrapper = document.createElement('button');
  wrapper.type = 'button';
  Object.assign(wrapper.style, {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    background: 'transparent',
    border: 'none',
    padding: '4px',
    margin: '0',
    cursor: 'pointer',
    outline: 'none',
    touchAction: 'manipulation',
  });
  wrapper.addEventListener('click', (event) => {
    event.stopPropagation();
    onSelect();
  });

  const pill = document.createElement('div');
  Object.assign(pill.style, {
    fontFamily: fonts.bold,
    borderRadius: '999px',
    whiteSpace: 'nowrap',
    maxWidth: '190px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    letterSpacing: '0.2px',
    boxShadow: '0 3px 10px rgba(0, 0, 0, 0.38)',
    transition: 'background-color 180ms ease, color 180ms ease, border-color 180ms ease',
  });

  const tail = document.createElement('div');
  Object.assign(tail.style, {
    width: '0',
    height: '0',
    borderLeft: '7px solid transparent',
    borderRight: '7px solid transparent',
    marginTop: '-1px',
    marginBottom: '2px',
    filter: 'drop-shadow(0 2px 2px rgba(0, 0, 0, 0.25))',
  });

  const dot = document.createElement('div');
  Object.assign(dot.style, {
    borderRadius: '50%',
    boxShadow: '0 2px 6px rgba(0, 0, 0, 0.45)',
    transition: 'background-color 180ms ease, border-color 180ms ease',
  });

  wrapper.appendChild(pill);
  wrapper.appendChild(tail);
  wrapper.appendChild(dot);

  function update({ label, fullName, isNearest, isFocused, distanceText }: PassengerPinStyle) {
    const showDistance = (isNearest || isFocused) && distanceText !== null;
    pill.textContent = showDistance ? `${label} · ${distanceText}` : label;
    wrapper.setAttribute(
      'aria-label',
      showDistance ? `Pasajero ${fullName}, a ${distanceText}` : `Pasajero ${fullName}`,
    );

    if (isNearest) {
      Object.assign(pill.style, {
        background: colors.accent,
        color: colors.dark,
        border: `2.5px solid ${colors.dark}`,
        fontSize: '16px',
        lineHeight: '20px',
        padding: '6px 13px',
      });
      tail.style.borderTop = `8px solid ${colors.dark}`;
      Object.assign(dot.style, {
        width: '22px',
        height: '22px',
        background: colors.accent,
        border: `3px solid ${colors.dark}`,
      });
      wrapper.style.zIndex = isFocused ? '16' : '12';
    } else if (isFocused) {
      Object.assign(pill.style, {
        background: colors.primary,
        color: colors.white,
        border: `2.5px solid ${colors.white}`,
        fontSize: '16px',
        lineHeight: '20px',
        padding: '6px 13px',
      });
      tail.style.borderTop = `8px solid ${colors.white}`;
      Object.assign(dot.style, {
        width: '22px',
        height: '22px',
        background: colors.primary,
        border: `3px solid ${colors.white}`,
      });
      wrapper.style.zIndex = '15';
    } else {
      Object.assign(pill.style, {
        background: colors.dark,
        color: colors.white,
        border: `2px solid ${colors.white}`,
        fontSize: '15px',
        lineHeight: '19px',
        padding: '5px 12px',
      });
      tail.style.borderTop = `8px solid ${colors.white}`;
      Object.assign(dot.style, {
        width: '20px',
        height: '20px',
        background: colors.primary,
        border: `3px solid ${colors.white}`,
      });
      wrapper.style.zIndex = '2';
    }
  }

  return { element: wrapper, update };
}

type FitPadding = { top: number; bottom: number; left: number; right: number };

function cameraFor(
  map: MapLibreMap,
  driver: LatLng | null,
  passengers: ReadonlyArray<PassengerMarker>,
  focusMode: FocusMode,
  padding: FitPadding,
) {
  let framing = null;
  if (focusMode.kind === 'nearest') {
    const nearest = nearestPassenger(driver, passengers);
    framing = driver && nearest ? framingFor(driver, nearest.passenger) : framingForMany(driver, passengers);
  } else if (focusMode.kind === 'passenger') {
    const target = passengers.find((p) => p.userId === focusMode.userId) ?? null;
    if (target) {
      framing = driver ? framingFor(driver, target) : framingForMany(null, [target]);
    } else {
      framing = framingForMany(driver, passengers);
    }
  } else {
    framing = framingForMany(driver, passengers);
  }
  if (!framing) return null;
  if ('center' in framing) return { center: { lng: framing.center[0], lat: framing.center[1] }, zoom: framing.zoom };
  const [west, south, east, north] = framing.bounds;
  return (
    map.cameraForBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding, maxZoom: CLOSE_UP_ZOOM },
    ) ?? { center: { lng: (west + east) / 2, lat: (south + north) / 2 }, zoom: CLOSE_UP_ZOOM }
  );
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const ROUTE_SOURCE_ID = 'driving-route';
const ROUTE_CASING_LAYER_ID = 'driving-route-casing';
const ROUTE_LINE_LAYER_ID = 'driving-route-line';

export function PassengersMap({
  driverPosition,
  passengers,
  height = DEFAULT_MAP_HEIGHT,
  fullBleed = false,
  topOverlay,
  bottomAction,
  fetchRoute,
}: PassengersMapProps) {
  const insets = useSafeAreaInsets();
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const driverMarkerRef = useRef<Marker | null>(null);
  const passengerMarkersRef = useRef<Map<string, ManagedPassengerMarker>>(new Map());
  const passengersRef = useRef<PassengerMarker[]>(passengers);
  passengersRef.current = passengers;
  const shownRef = useRef<LatLng | null>(null);
  const frameRef = useRef<number | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<FocusMode>({ kind: 'all' });
  const [focusMode, setFocusMode] = useState<FocusMode>({ kind: 'all' });

  const fitPadding = useMemo<FitPadding>(
    () =>
      fullBleed
        ? {
            top: Math.round(insets.top) + 124,
            bottom: Math.round(insets.bottom) + (bottomAction ? 176 : 96),
            left: 64,
            right: 64,
          }
        : FIT_PADDING,
    [fullBleed, insets.top, insets.bottom, bottomAction],
  );
  const fitPaddingRef = useRef<FitPadding>(fitPadding);
  fitPaddingRef.current = fitPadding;

  const labels = useMemo(() => buildPassengerLabels(passengers), [passengers]);
  const nearest = useMemo(() => nearestPassenger(driverPosition, passengers), [driverPosition, passengers]);
  const focusedId = focusMode.kind === 'passenger' ? focusMode.userId : null;
  const routeTarget = useMemo(() => {
    if (focusedId) {
      const target = passengers.find((p) => p.userId === focusedId);
      if (target) return { userId: target.userId, lat: target.lat, lng: target.lng };
    }
    return nearest ? { userId: nearest.passenger.userId, lat: nearest.passenger.lat, lng: nearest.passenger.lng } : null;
  }, [focusedId, passengers, nearest]);
  const { route: drivingRoute, targetUserId: routeTargetUserId } = useDrivingRoute(driverPosition, routeTarget, fetchRoute);
  const activeRoute = useMemo(
    () => (drivingRoute ? trimRouteToDriver(drivingRoute, driverPosition) : null),
    [drivingRoute, driverPosition],
  );
  const routeGeoJson = useMemo(() => routeToGeoJson(activeRoute), [activeRoute]);
  const routeGeoJsonRef = useRef(routeGeoJson);
  routeGeoJsonRef.current = routeGeoJson;

  function focusOn(mode: FocusMode) {
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    const map = mapRef.current;
    if (!map) return;
    const cam = cameraFor(map, shownRef.current ?? driverPosition, passengersRef.current, mode, fitPaddingRef.current);
    if (cam) map.easeTo({ ...cam, duration: 500 });
  }

  const focusOnRef = useRef(focusOn);
  focusOnRef.current = focusOn;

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
      if (!map.getSource(ROUTE_SOURCE_ID)) {
        map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: routeGeoJsonRef.current });
        map.addLayer({
          id: ROUTE_CASING_LAYER_ID,
          type: 'line',
          source: ROUTE_SOURCE_ID,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': colors.dark, 'line-width': 9, 'line-opacity': 0.85 },
        });
        map.addLayer({
          id: ROUTE_LINE_LAYER_ID,
          type: 'line',
          source: ROUTE_SOURCE_ID,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': colors.primary, 'line-width': 5.5, 'line-opacity': 0.95 },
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
      for (const entry of passengerMarkersRef.current.values()) entry.marker.remove();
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
      driverMarkerRef.current = new Marker({ element: createDriverPin(), anchor: 'bottom', offset: PIN_OFFSET })
        .setLngLat(target)
        .addTo(map);
      shownRef.current = target;
      const cam = cameraFor(map, target, passengersRef.current, focusModeRef.current, fitPaddingRef.current);
      if (cam) map.jumpTo(cam);
      return;
    }

    const from = shownRef.current ?? target;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    if (prefersReducedMotion()) {
      driverMarkerRef.current.setLngLat(target);
      shownRef.current = target;
      if (followRef.current) {
        const cam = cameraFor(map, target, passengersRef.current, focusModeRef.current, fitPaddingRef.current);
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
        const cam = cameraFor(map, point, passengersRef.current, focusModeRef.current, fitPaddingRef.current);
        if (cam) map.jumpTo(cam);
      }
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [driverPosition]);

  // If the driver focused a specific passenger who has since been picked up, return to showing all.
  useEffect(() => {
    if (focusMode.kind === 'passenger' && !passengers.some((p) => p.userId === focusMode.userId)) {
      const next: FocusMode = { kind: 'all' };
      focusModeRef.current = next;
      setFocusMode(next);
    }
  }, [passengers, focusMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const activeIds = new Set(passengers.map((p) => p.userId));
    for (const [id, entry] of passengerMarkersRef.current) {
      if (!activeIds.has(id)) {
        entry.marker.remove();
        passengerMarkersRef.current.delete(id);
      }
    }
    const nearestId = nearest?.passenger.userId ?? null;
    const focusedId = focusMode.kind === 'passenger' ? focusMode.userId : null;

    for (const p of passengers) {
      const isNearest = p.userId === nearestId;
      const isFocused = p.userId === focusedId;
      const dist = driverPosition ? formatDistance(distanceMeters(driverPosition, p)) : null;
      const pinState: PassengerPinStyle = {
        label: labels[p.userId] ?? p.name,
        fullName: p.name,
        isNearest,
        isFocused,
        distanceText: dist,
      };
      const existing = passengerMarkersRef.current.get(p.userId);
      if (existing) {
        existing.marker.setLngLat({ lng: p.lng, lat: p.lat });
        existing.update(pinState);
      } else {
        const pin = createPassengerPin(() => focusOnRef.current({ kind: 'passenger', userId: p.userId }));
        pin.update(pinState);
        const marker = new Marker({ element: pin.element, anchor: 'bottom' })
          .setLngLat({ lng: p.lng, lat: p.lat })
          .addTo(map);
        passengerMarkersRef.current.set(p.userId, { marker, update: pin.update });
      }
    }
  }, [passengers, labels, nearest, driverPosition, focusMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    // Do not gate on `map.isStyleLoaded()` — in MapLibre GL JS that returns false while map tiles
    // are still streaming in (e.g. right after `jumpTo`), which would silently drop the route update.
    const source = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(routeGeoJson);
  }, [routeGeoJson]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followRef.current) return;
    const cam = cameraFor(map, shownRef.current, passengers, focusModeRef.current, fitPaddingRef.current);
    if (cam) map.jumpTo(cam);
  }, [passengers]);

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearestId = nearest?.passenger.userId ?? null;
  const nearestLabel = nearest ? labels[nearest.passenger.userId] ?? nearest.passenger.name : null;
  const nearestRouteSummary =
    activeRoute && nearestId && routeTargetUserId === nearestId
      ? `${formatDistance(activeRoute.distanceMeters)} · ${formatDuration(activeRoute.durationSeconds)}`
      : nearest
        ? formatDistance(nearest.distanceMeters)
        : null;
  const showAllButton = (focusMode.kind !== 'all' || !following) && passengers.length > 1;
  const hasMapControls = Boolean((nearest && nearestLabel) || (hasAnyPosition && !following));
  const bottomOffset = (fullBleed ? insets.bottom : 0) + 12;

  return (
    <MapFrame near={false} height={height} fullBleed={fullBleed}>
      <View ref={containerRef} style={styles.fill} nativeID="passengers-map" />
      {!hasAnyPosition && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.overlayText}>Esperando ubicaciones…</Text>
        </View>
      )}
      {topOverlay && (
        <View style={[styles.topOverlay, { paddingTop: (fullBleed ? insets.top : 0) + 8 }]} pointerEvents="box-none">
          {topOverlay}
        </View>
      )}
      {(hasMapControls || bottomAction) && (
        <View style={[styles.bottomOverlay, { bottom: bottomOffset }]} pointerEvents="box-none">
          {nearest && nearestLabel ? (
            <View style={styles.controls} pointerEvents="box-none">
              {showAllButton && (
                <Pressable
                  onPress={() => focusOn({ kind: 'all' })}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.recenter, pressed && styles.btnPressed]}
                >
                  <Text style={styles.recenterText}>Ver todos</Text>
                </Pressable>
              )}
              <Pressable
                onPress={() => focusOn({ kind: 'nearest' })}
                accessibilityRole="button"
                style={({ pressed }) => [styles.nearestBtn, pressed && styles.btnPressed]}
              >
                <Text style={styles.nearestText} numberOfLines={1}>
                  {`Más cercano: ${nearestLabel} · ${nearestRouteSummary}`}
                </Text>
              </Pressable>
            </View>
          ) : (
            hasAnyPosition &&
            !following && (
              <Pressable
                onPress={() => focusOn({ kind: 'all' })}
                accessibilityRole="button"
                style={({ pressed }) => [styles.recenter, pressed && styles.btnPressed]}
              >
                <Text style={styles.recenterText}>Centrar mapa</Text>
              </Pressable>
            )
          )}
          {bottomAction && <View style={styles.bottomAction}>{bottomAction}</View>}
        </View>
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
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    gap: 8,
    zIndex: 10,
  },
  bottomOverlay: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'column',
    gap: 10,
    zIndex: 10,
  },
  controls: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 8,
  },
  bottomAction: {
    width: '100%',
    borderRadius: 10,
    boxShadow: '0px 4px 12px rgba(0, 0, 0, 0.25)',
  },
  nearestBtn: {
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: colors.dark,
    borderRadius: 999,
    minHeight: 46,
    maxWidth: '100%',
    paddingVertical: 11,
    paddingHorizontal: 18,
    justifyContent: 'center',
    alignItems: 'center',
    boxShadow: '0px 3px 10px rgba(0, 0, 0, 0.28)',
  },
  nearestText: { fontFamily: fonts.bold, fontSize: 15, color: colors.dark },
  btnPressed: { opacity: 0.85 },
  recenter: {
    alignSelf: 'flex-start',
    backgroundColor: colors.dark,
    borderWidth: 2,
    borderColor: colors.white,
    borderRadius: 999,
    minHeight: 46,
    paddingVertical: 11,
    paddingHorizontal: 18,
    justifyContent: 'center',
    alignItems: 'center',
    boxShadow: '0px 3px 10px rgba(0, 0, 0, 0.28)',
  },
  recenterText: { fontFamily: fonts.bold, fontSize: 15, color: colors.white },
});
