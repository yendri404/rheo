import { Camera, GeoJSONSource, Layer, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts } from '../ui/theme';
import { DriverPointer, driverPointerHeightForWidth, driverPointerOffset } from './driver-pointer';
import { formatDuration, routeToGeoJson, trimRouteToDriver } from './driving-route';
import { framingFor, framingForMany, safeViewportPadding, type FitPadding, type Framing } from './framing';
import { MapFrame } from './map-frame';
import { buildPassengerLabels } from './passenger-label';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { distanceMeters, formatDistance, nearestPassenger, type LatLng } from './proximity';
import { useDrivingRoute } from './use-driving-route';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
const GLIDE_MS = 1_800;
const FOCUS_ANIMATION_MS = 650;
const PIN_WIDTH = 42;
const PIN_HEIGHT = driverPointerHeightForWidth(PIN_WIDTH);
const PIN_OFFSET = driverPointerOffset(PIN_WIDTH);
const CARACAS: [number, number] = [-66.9146, 10.5061];

type FocusMode = 'all' | 'selected';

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

export function NativePassengersMap({
  driverPosition,
  passengers,
  height = DEFAULT_MAP_HEIGHT,
  fullBleed = false,
  topOverlay,
  bottomAction,
  fetchRoute,
}: PassengersMapProps) {
  const insets = useSafeAreaInsets();
  const cameraRef = useRef<CameraRef>(null);
  const reduceMotion = useReducedMotion();
  const [ready, setReady] = useState(false);
  const [shown, setShown] = useState<LatLng | null>(null);
  const shownRef = useRef<LatLng | null>(null);
  const frameRef = useRef<number | null>(null);
  const animatingUntilRef = useRef(0);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<FocusMode>('all');
  const [focusMode, setFocusMode] = useState<FocusMode>('all');
  const selectedUserIdRef = useRef<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const passengersRef = useRef(passengers);
  passengersRef.current = passengers;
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

  function framingForMode(
    driver: LatLng | null,
    list: ReadonlyArray<PassengerMarker>,
    mode: FocusMode,
    activeSelectedUserId: string | null,
  ): Framing | null {
    if (mode === 'selected') {
      const target = resolveSelectedPassenger(driver, list, activeSelectedUserId);
      if (target) return driver ? framingFor(driver, target) : framingForMany(null, [target]);
    }
    return framingForMany(driver, list);
  }

  function show(point: LatLng) {
    shownRef.current = point;
    setShown(point);
  }

  function moveCamera(framing: Framing | null, duration: number, easing: 'linear' | 'ease' = 'ease') {
    const camera = cameraRef.current;
    if (!camera || !framing) return;
    if (easing === 'ease' && duration > 0) {
      animatingUntilRef.current = Date.now() + duration;
    }
    if ('bounds' in framing) {
      camera.fitBounds(framing.bounds, { padding: fitPaddingRef.current, duration, easing });
    } else {
      camera.easeTo({ center: framing.center, zoom: framing.zoom, padding: fitPaddingRef.current, duration, easing });
    }
  }

  useEffect(() => {
    if (!driverPosition) return;
    const target = { lat: driverPosition.lat, lng: driverPosition.lng };
    const from = shownRef.current;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);

    if (!from || reduceMotion) {
      show(target);
      if (followRef.current) {
        moveCamera(framingForMode(target, passengersRef.current, focusModeRef.current, selectedUserIdRef.current), 0, 'linear');
      }
      return;
    }
    if (followRef.current && Date.now() >= animatingUntilRef.current) {
      moveCamera(
        framingForMode(target, passengersRef.current, focusModeRef.current, selectedUserIdRef.current),
        GLIDE_MS,
        'linear',
      );
    }
    const startedAt = Date.now();
    const step = () => {
      const t = Math.min(1, (Date.now() - startedAt) / GLIDE_MS);
      show({ lat: from.lat + (target.lat - from.lat) * t, lng: from.lng + (target.lng - from.lng) * t });
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [driverPosition, reduceMotion]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  // Once the selected passenger is picked up, clear the manual selection so the route
  // automatically recalculates to the next closest passenger and smoothly re-frames.
  useEffect(() => {
    if (selectedUserId !== null && !passengers.some((p) => p.userId === selectedUserId)) {
      selectedUserIdRef.current = null;
      setSelectedUserId(null);
      if (ready && followRef.current) {
        moveCamera(
          framingForMode(shownRef.current ?? driverPosition, passengers, focusModeRef.current, null),
          reduceMotion ? 0 : FOCUS_ANIMATION_MS,
          'ease',
        );
      }
    }
  }, [passengers, selectedUserId, ready, reduceMotion]);

  useEffect(() => {
    if (ready && followRef.current) {
      moveCamera(
        framingForMode(shownRef.current, passengers, focusModeRef.current, selectedUserIdRef.current),
        reduceMotion ? 0 : 500,
        'ease',
      );
    }
  }, [passengers, reduceMotion, ready]);

  const onRegionWillChange = useCallback(({ nativeEvent }: { nativeEvent: { userInteraction: boolean } }) => {
    if (!nativeEvent.userInteraction) return;
    followRef.current = false;
    setFollowing(false);
  }, []);
  const onStyleLoaded = useCallback(() => setReady(true), []);

  function applyFocus(mode: FocusMode, nextSelectedUserId: string | null) {
    selectedUserIdRef.current = nextSelectedUserId;
    setSelectedUserId(nextSelectedUserId);
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    moveCamera(
      framingForMode(shownRef.current ?? driverPosition, passengersRef.current, mode, nextSelectedUserId),
      reduceMotion ? 0 : FOCUS_ANIMATION_MS,
      'ease',
    );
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

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearestId = nearest?.passenger.userId ?? null;
  const selectedPassenger = useMemo(
    () => resolveSelectedPassenger(driverPosition, passengers, selectedUserId),
    [driverPosition, passengers, selectedUserId],
  );
  const selectedId = selectedPassenger?.userId ?? null;
  const selectedLabel = selectedPassenger ? labels[selectedPassenger.userId] ?? selectedPassenger.name : null;
  const showAllButton = (focusMode !== 'all' || !following) && passengers.length > 1;
  const showNearestButton = nearest !== null && passengers.length > 1;
  const hasSecondaryControls = showAllButton || showNearestButton;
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
  const selectedDistanceMeters =
    driverPosition && selectedPassenger ? distanceMeters(driverPosition, selectedPassenger) : null;
  const selectedRouteSummary =
    activeRoute && selectedId && routeTargetUserId === selectedId
      ? `${formatDistance(activeRoute.distanceMeters)} · ${formatDuration(activeRoute.durationSeconds)}`
      : selectedDistanceMeters !== null
        ? formatDistance(selectedDistanceMeters)
        : null;
  const selectedButtonPrefix = selectedId !== null && selectedId === nearestId ? 'Más cercano' : 'Destino';

  // Render selected and nearest passengers last so their name pills sit above other markers.
  const orderedPassengers = useMemo(() => {
    const rank = (userId: string) => {
      if (userId === selectedId) return 2;
      if (userId === nearestId) return 1;
      return 0;
    };
    return [...passengers].sort((a, b) => rank(a.userId) - rank(b.userId));
  }, [passengers, nearestId, selectedId]);

  const hasMapControls = Boolean((selectedPassenger && selectedLabel) || (hasAnyPosition && !following));

  return (
    <MapFrame near={false} height={height} fullBleed={fullBleed}>
      <Map
        style={styles.fill}
        onLayout={(e) => {
          const { width, height: h } = e.nativeEvent.layout;
          setMapSize((prev) => (prev.width === width && prev.height === h ? prev : { width, height: h }));
        }}
        mapStyle={MAP_STYLE}
        logo={false}
        compass={false}
        attributionPosition={{
          bottom: fullBleed ? Math.round(insets.bottom) + (bottomAction ? 76 : 12) : 8,
          right: 12,
        }}
        dragPan
        onRegionWillChange={onRegionWillChange}
        onDidFinishLoadingStyle={onStyleLoaded}
      >
        <Camera ref={cameraRef} initialViewState={{ center: CARACAS, zoom: 15 }} />
        {ready && drivingRoute && (
          <GeoJSONSource id="driving-route" data={routeGeoJson}>
            <Layer
              id="driving-route-casing"
              type="line"
              layout={{ 'line-join': 'round', 'line-cap': 'round' }}
              paint={{ 'line-color': colors.dark, 'line-width': 9, 'line-opacity': 0.85 }}
            />
            <Layer
              id="driving-route-line"
              type="line"
              layout={{ 'line-join': 'round', 'line-cap': 'round' }}
              paint={{ 'line-color': colors.primary, 'line-width': 5.5, 'line-opacity': 0.95 }}
            />
          </GeoJSONSource>
        )}
        {orderedPassengers.map((p) => {
          const isSelected = p.userId === selectedId;
          const isNearest = p.userId === nearestId;
          const label = labels[p.userId] ?? p.name;
          const dist = driverPosition ? formatDistance(distanceMeters(driverPosition, p)) : null;
          const showDistance = (isSelected || isNearest) && dist !== null;
          const displayText = showDistance ? `${label} · ${dist}` : label;

          return (
            <Marker
              key={p.userId}
              id={`passenger-${p.userId}`}
              lngLat={[p.lng, p.lat]}
              anchor="bottom"
              onPress={() => selectPassenger(p.userId)}
            >
              <Pressable
                onPress={() => selectPassenger(p.userId)}
                accessibilityRole="button"
                accessibilityLabel={showDistance ? `Pasajero ${p.name}, a ${dist}` : `Pasajero ${p.name}`}
                style={styles.passengerMarker}
              >
                <View
                  style={[
                    styles.passengerPill,
                    isSelected ? styles.passengerPillNearest : isNearest ? styles.passengerPillFocused : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.passengerName,
                      isSelected ? styles.passengerNameNearest : isNearest ? styles.passengerNameFocused : null,
                    ]}
                    numberOfLines={1}
                  >
                    {displayText}
                  </Text>
                </View>
                <View
                  style={[
                    styles.passengerTail,
                    isSelected ? styles.passengerTailNearest : null,
                  ]}
                />
                <View
                  style={[
                    styles.passengerDot,
                    isSelected ? styles.passengerDotNearest : isNearest ? styles.passengerDotFocused : null,
                  ]}
                />
              </Pressable>
            </Marker>
          );
        })}
        {shown && (
          <Marker id="driver" lngLat={[shown.lng, shown.lat]} anchor="bottom" offset={PIN_OFFSET}>
            <View style={styles.pin} accessibilityLabel="Tu ubicación">
              <DriverPointer width={PIN_WIDTH} />
            </View>
          </Marker>
        )}
      </Map>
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
  pin: { width: PIN_WIDTH, height: PIN_HEIGHT, alignItems: 'center', justifyContent: 'flex-end' },
  passengerMarker: { alignItems: 'center', padding: 4 },
  passengerPill: {
    backgroundColor: colors.dark,
    borderWidth: 2,
    borderColor: colors.white,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 5,
    elevation: 6,
  },
  passengerPillNearest: {
    backgroundColor: colors.accent,
    borderWidth: 2.5,
    borderColor: colors.dark,
    paddingHorizontal: 13,
    paddingVertical: 6,
    elevation: 8,
  },
  passengerPillFocused: {
    backgroundColor: colors.primary,
    borderWidth: 2.5,
    borderColor: colors.white,
    paddingHorizontal: 13,
    paddingVertical: 6,
    elevation: 8,
  },
  passengerName: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 19,
    color: colors.white,
    maxWidth: 185,
  },
  passengerNameNearest: {
    fontSize: 16,
    lineHeight: 20,
    color: colors.dark,
  },
  passengerNameFocused: {
    fontSize: 16,
    lineHeight: 20,
    color: colors.white,
  },
  passengerTail: {
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 8,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: colors.white,
    marginTop: -1,
    marginBottom: 2,
  },
  passengerTailNearest: {
    borderTopColor: colors.dark,
  },
  passengerDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primary,
    borderWidth: 3,
    borderColor: colors.white,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.4,
    shadowRadius: 3,
    elevation: 5,
  },
  passengerDotNearest: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.accent,
    borderColor: colors.dark,
  },
  passengerDotFocused: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.primary,
    borderColor: colors.white,
  },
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
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 6,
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
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 5,
    elevation: 6,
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
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 5,
    elevation: 6,
  },
  recenterText: { fontFamily: fonts.bold, fontSize: 15, color: colors.white },
});
