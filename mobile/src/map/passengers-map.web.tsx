import { Map as MapLibreMap, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts } from '../ui/theme';
import { driverPointerHeightForWidth, driverPointerOffset, driverPointerSvgHtml } from './driver-pointer';
import { formatDuration, routeToGeoJson, trimRouteToDriver } from './driving-route';
import { CLOSE_UP_ZOOM, framingFor, framingForMany, safeViewportPadding, type FitPadding } from './framing';
import { MapFrame } from './map-frame';
import { buildPassengerLabels } from './passenger-label';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { distanceMeters, formatDistance, nearestPassenger, type LatLng } from './proximity';
import { useDrivingRoute } from './use-driving-route';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
const GLIDE_MS = 1_800;
const FOCUS_ANIMATION_MS = 650;
const ZERO_PADDING: FitPadding = { top: 0, bottom: 0, left: 0, right: 0 };
const PIN_WIDTH = 42;
const PIN_HEIGHT = driverPointerHeightForWidth(PIN_WIDTH);
const PIN_OFFSET = driverPointerOffset(PIN_WIDTH);

type FocusMode = 'all' | 'selected';

type PassengerPinStyle = {
  label: string;
  fullName: string;
  isSelected: boolean;
  isNearest: boolean;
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

  function update({ label, fullName, isSelected, isNearest, distanceText }: PassengerPinStyle) {
    const showDistance = (isSelected || isNearest) && distanceText !== null;
    pill.textContent = showDistance ? `${label} · ${distanceText}` : label;
    wrapper.setAttribute(
      'aria-label',
      showDistance ? `Pasajero ${fullName}, a ${distanceText}` : `Pasajero ${fullName}`,
    );

    if (isSelected) {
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
      wrapper.style.zIndex = '16';
    } else if (isNearest) {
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
      wrapper.style.zIndex = '12';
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

function resolveSelectedPassenger(
  driver: LatLng | null,
  passengers: ReadonlyArray<PassengerMarker>,
  selectedUserId: string | null,
): PassengerMarker | null {
  if (selectedUserId) {
    const match = passengers.find((p) => p.userId === selectedUserId);
    if (match) return match;
  }
  return nearestPassenger(driver, passengers)?.passenger ?? null;
}

function cameraFor(
  map: MapLibreMap,
  driver: LatLng | null,
  passengers: ReadonlyArray<PassengerMarker>,
  focusMode: FocusMode,
  selectedUserId: string | null,
  padding: FitPadding,
) {
  let framing = null;
  if (focusMode === 'selected') {
    const target = resolveSelectedPassenger(driver, passengers, selectedUserId);
    if (target) {
      framing = driver ? framingFor(driver, target) : framingForMany(null, [target]);
    } else {
      framing = framingForMany(driver, passengers);
    }
  } else {
    framing = framingForMany(driver, passengers);
  }
  if (!framing) return null;
  if ('center' in framing) {
    return { center: { lng: framing.center[0], lat: framing.center[1] }, zoom: framing.zoom, padding };
  }
  const [west, south, east, north] = framing.bounds;
  const bounded =
    map.cameraForBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding, maxZoom: CLOSE_UP_ZOOM },
    ) ?? { center: { lng: (west + east) / 2, lat: (south + north) / 2 }, zoom: CLOSE_UP_ZOOM };
  // `cameraForBounds` already offsets `center` and `zoom` for `padding`; reset map padding to 0
  // so it is never double-applied after a close-up `center` stop.
  return { ...bounded, padding: ZERO_PADDING };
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
  const animatingUntilRef = useRef(0);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<FocusMode>('all');
  const [focusMode, setFocusMode] = useState<FocusMode>('all');
  const selectedUserIdRef = useRef<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);
  const [bottomOverlayHeight, setBottomOverlayHeight] = useState(0);

  const bottomOffset = (fullBleed ? insets.bottom : 0) + 12;
  const fallbackTop = topOverlay ? Math.round(insets.top) + 152 : fullBleed ? Math.round(insets.top) + 16 : 16;
  const fallbackBottom = (bottomAction ? 178 : 112) + bottomOffset;

  const fitPadding = useMemo<FitPadding>(
    () =>
      safeViewportPadding({
        mapWidth: mapSize.width,
        mapHeight: mapSize.height,
        topOverlayHeight: topOverlay ? (topOverlayHeight > 0 ? topOverlayHeight : fallbackTop) : 0,
        bottomOverlayHeight: bottomOverlayHeight > 0 ? bottomOverlayHeight + bottomOffset : fallbackBottom,
      }),
    [mapSize.width, mapSize.height, topOverlay, topOverlayHeight, fallbackTop, bottomOverlayHeight, bottomOffset, fallbackBottom],
  );
  const fitPaddingRef = useRef<FitPadding>(fitPadding);
  fitPaddingRef.current = fitPadding;

  const labels = useMemo(() => buildPassengerLabels(passengers), [passengers]);
  const nearest = useMemo(() => nearestPassenger(driverPosition, passengers), [driverPosition, passengers]);
  const selectedPassenger = useMemo(
    () => resolveSelectedPassenger(driverPosition, passengers, selectedUserId),
    [driverPosition, passengers, selectedUserId],
  );
  const selectedId = selectedPassenger?.userId ?? null;
  const routeTarget = useMemo(
    () =>
      selectedPassenger
        ? { userId: selectedPassenger.userId, lat: selectedPassenger.lat, lng: selectedPassenger.lng }
        : null,
    [selectedPassenger],
  );
  const { route: drivingRoute, targetUserId: routeTargetUserId } = useDrivingRoute(driverPosition, routeTarget, fetchRoute);
  const activeRoute = useMemo(
    () => (drivingRoute ? trimRouteToDriver(drivingRoute, driverPosition) : null),
    [drivingRoute, driverPosition],
  );
  const routeGeoJson = useMemo(() => routeToGeoJson(activeRoute), [activeRoute]);
  const routeGeoJsonRef = useRef(routeGeoJson);
  routeGeoJsonRef.current = routeGeoJson;

  function easeToCamera(map: MapLibreMap, cam: ReturnType<typeof cameraFor>, duration = FOCUS_ANIMATION_MS) {
    if (!cam) return;
    const ms = prefersReducedMotion() ? 0 : duration;
    if (ms <= 0) {
      animatingUntilRef.current = 0;
      map.jumpTo(cam);
      return;
    }
    animatingUntilRef.current = performance.now() + ms;
    map.easeTo({ ...cam, duration: ms });
  }

  function applyFocus(mode: FocusMode, nextSelectedUserId: string | null) {
    selectedUserIdRef.current = nextSelectedUserId;
    setSelectedUserId(nextSelectedUserId);
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    const map = mapRef.current;
    if (!map) return;
    const cam = cameraFor(
      map,
      shownRef.current ?? driverPosition,
      passengersRef.current,
      mode,
      nextSelectedUserId,
      fitPaddingRef.current,
    );
    easeToCamera(map, cam, FOCUS_ANIMATION_MS);
  }

  function selectPassenger(userId: string) {
    applyFocus('selected', userId);
  }

  function selectNearest() {
    applyFocus('selected', null);
  }

  function focusSelected() {
    applyFocus('selected', selectedUserIdRef.current);
  }

  function focusAll() {
    applyFocus('all', selectedUserIdRef.current);
  }

  const selectPassengerRef = useRef(selectPassenger);
  selectPassengerRef.current = selectPassenger;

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
      const cam = cameraFor(
        map,
        target,
        passengersRef.current,
        focusModeRef.current,
        selectedUserIdRef.current,
        fitPaddingRef.current,
      );
      if (cam) map.jumpTo(cam);
      return;
    }

    const from = shownRef.current ?? target;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    if (prefersReducedMotion()) {
      driverMarkerRef.current.setLngLat(target);
      shownRef.current = target;
      if (followRef.current) {
        const cam = cameraFor(
          map,
          target,
          passengersRef.current,
          focusModeRef.current,
          selectedUserIdRef.current,
          fitPaddingRef.current,
        );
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
      if (followRef.current && time >= animatingUntilRef.current) {
        const cam = cameraFor(
          map,
          point,
          passengersRef.current,
          focusModeRef.current,
          selectedUserIdRef.current,
          fitPaddingRef.current,
        );
        if (cam) map.jumpTo(cam);
      }
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [driverPosition]);

  // Once the selected passenger is picked up, clear the manual selection so the route
  // automatically recalculates to the next closest passenger and smoothly re-frames.
  useEffect(() => {
    if (selectedUserId !== null && !passengers.some((p) => p.userId === selectedUserId)) {
      selectedUserIdRef.current = null;
      setSelectedUserId(null);
      const map = mapRef.current;
      if (map && followRef.current) {
        const cam = cameraFor(
          map,
          shownRef.current ?? driverPosition,
          passengers,
          focusModeRef.current,
          null,
          fitPaddingRef.current,
        );
        easeToCamera(map, cam, FOCUS_ANIMATION_MS);
      }
    }
  }, [passengers, selectedUserId]);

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

    for (const p of passengers) {
      const isSelected = p.userId === selectedId;
      const isNearest = p.userId === nearestId;
      const dist = driverPosition ? formatDistance(distanceMeters(driverPosition, p)) : null;
      const pinState: PassengerPinStyle = {
        label: labels[p.userId] ?? p.name,
        fullName: p.name,
        isSelected,
        isNearest,
        distanceText: dist,
      };
      const existing = passengerMarkersRef.current.get(p.userId);
      if (existing) {
        existing.marker.setLngLat({ lng: p.lng, lat: p.lat });
        existing.update(pinState);
      } else {
        const pin = createPassengerPin(() => selectPassengerRef.current(p.userId));
        pin.update(pinState);
        const marker = new Marker({ element: pin.element, anchor: 'bottom' })
          .setLngLat({ lng: p.lng, lat: p.lat })
          .addTo(map);
        passengerMarkersRef.current.set(p.userId, { marker, update: pin.update });
      }
    }
  }, [passengers, labels, nearest, driverPosition, selectedId]);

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
    const cam = cameraFor(
      map,
      shownRef.current,
      passengers,
      focusModeRef.current,
      selectedUserIdRef.current,
      fitPaddingRef.current,
    );
    easeToCamera(map, cam, 500);
  }, [passengers]);

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearestId = nearest?.passenger.userId ?? null;
  const selectedLabel = selectedPassenger ? labels[selectedPassenger.userId] ?? selectedPassenger.name : null;
  const selectedDistanceMeters =
    driverPosition && selectedPassenger ? distanceMeters(driverPosition, selectedPassenger) : null;
  const selectedRouteSummary =
    activeRoute && selectedId && routeTargetUserId === selectedId
      ? `${formatDistance(activeRoute.distanceMeters)} · ${formatDuration(activeRoute.durationSeconds)}`
      : selectedDistanceMeters !== null
        ? formatDistance(selectedDistanceMeters)
        : null;
  const selectedButtonPrefix = selectedId !== null && selectedId === nearestId ? 'Más cercano' : 'Destino';
  const showAllButton = (focusMode !== 'all' || !following) && passengers.length > 1;
  const showNearestButton = nearest !== null && passengers.length > 1;
  const hasSecondaryControls = showAllButton || showNearestButton;
  const hasMapControls = Boolean((selectedPassenger && selectedLabel) || (hasAnyPosition && !following));

  return (
    <MapFrame near={false} height={height} fullBleed={fullBleed}>
      <View
        ref={containerRef}
        style={styles.fill}
        nativeID="passengers-map"
        onLayout={(e) => {
          const { width, height: h } = e.nativeEvent.layout;
          setMapSize((prev) => (prev.width === width && prev.height === h ? prev : { width, height: h }));
        }}
      />
      {!hasAnyPosition && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.overlayText}>Esperando ubicaciones…</Text>
        </View>
      )}
      {topOverlay && (
        <View
          style={[styles.topOverlay, { paddingTop: (fullBleed ? insets.top : 0) + 8 }]}
          pointerEvents="box-none"
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            setTopOverlayHeight((prev) => (prev === h ? prev : h));
          }}
        >
          {topOverlay}
        </View>
      )}
      {(hasMapControls || bottomAction) && (
        <View
          style={[styles.bottomOverlay, { bottom: bottomOffset }]}
          pointerEvents="box-none"
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            setBottomOverlayHeight((prev) => (prev === h ? prev : h));
          }}
        >
          {selectedPassenger && selectedLabel ? (
            <View style={styles.controls} pointerEvents="box-none">
              {hasSecondaryControls && (
                <View style={styles.secondaryRow} pointerEvents="box-none">
                  {showAllButton && (
                    <Pressable
                      onPress={focusAll}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.recenter, pressed && styles.btnPressed]}
                    >
                      <Text style={styles.recenterText}>Ver todos</Text>
                    </Pressable>
                  )}
                  {showNearestButton && (
                    <Pressable
                      onPress={selectNearest}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.recenter, styles.nearestChip, pressed && styles.btnPressed]}
                    >
                      <Text style={styles.recenterText}>Más cercano</Text>
                    </Pressable>
                  )}
                </View>
              )}
              <Pressable
                onPress={focusSelected}
                accessibilityRole="button"
                style={({ pressed }) => [styles.nearestBtn, pressed && styles.btnPressed]}
              >
                <Text style={styles.nearestText} numberOfLines={1}>
                  {selectedRouteSummary
                    ? `${selectedButtonPrefix}: ${selectedLabel} · ${selectedRouteSummary}`
                    : `${selectedButtonPrefix}: ${selectedLabel}`}
                </Text>
              </Pressable>
            </View>
          ) : (
            hasAnyPosition &&
            !following && (
              <Pressable
                onPress={focusAll}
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
    width: '100%',
  },
  secondaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
  },
  nearestChip: {
    marginLeft: 'auto',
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
