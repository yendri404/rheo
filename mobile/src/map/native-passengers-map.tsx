import { Camera, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { Logo, logoHeightForWidth } from '../ui/logo';
import { colors, fonts } from '../ui/theme';
import { framingFor, framingForMany, type Framing } from './framing';
import { MapFrame } from './map-frame';
import { buildPassengerLabels } from './passenger-label';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { distanceMeters, formatDistance, nearestPassenger, type LatLng } from './proximity';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
// Extra horizontal & top room so large passenger name pills stay inside the viewport.
const FIT_PADDING = { top: 88, bottom: 88, left: 68, right: 68 };
const GLIDE_MS = 1_800;
const PIN_WIDTH = 52;
const PIN_HEIGHT = logoHeightForWidth(PIN_WIDTH);
const CARACAS: [number, number] = [-66.9146, 10.5061];

type FocusMode = { kind: 'all' } | { kind: 'nearest' } | { kind: 'passenger'; userId: string };

export function NativePassengersMap({ driverPosition, passengers, height = DEFAULT_MAP_HEIGHT }: PassengersMapProps) {
  const cameraRef = useRef<CameraRef>(null);
  const reduceMotion = useReducedMotion();
  const [ready, setReady] = useState(false);
  const [shown, setShown] = useState<LatLng | null>(null);
  const shownRef = useRef<LatLng | null>(null);
  const frameRef = useRef<number | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<FocusMode>({ kind: 'all' });
  const [focusMode, setFocusMode] = useState<FocusMode>({ kind: 'all' });
  const passengersRef = useRef(passengers);
  passengersRef.current = passengers;

  const labels = useMemo(() => buildPassengerLabels(passengers), [passengers]);
  const nearest = useMemo(() => nearestPassenger(driverPosition, passengers), [driverPosition, passengers]);

  function framingForMode(driver: LatLng | null, list: ReadonlyArray<PassengerMarker>, mode: FocusMode): Framing | null {
    if (mode.kind === 'nearest') {
      const closest = nearestPassenger(driver, list);
      if (driver && closest) return framingFor(driver, closest.passenger);
      return framingForMany(driver, list);
    }
    if (mode.kind === 'passenger') {
      const target = list.find((p) => p.userId === mode.userId) ?? null;
      if (target) return driver ? framingFor(driver, target) : framingForMany(null, [target]);
    }
    return framingForMany(driver, list);
  }

  function show(point: LatLng) {
    shownRef.current = point;
    setShown(point);
  }

  function moveCamera(framing: Framing | null, duration: number) {
    const camera = cameraRef.current;
    if (!camera || !framing) return;
    if ('bounds' in framing) camera.fitBounds(framing.bounds, { padding: FIT_PADDING, duration, easing: 'linear' });
    else camera.easeTo({ center: framing.center, zoom: framing.zoom, duration, easing: 'linear' });
  }

  useEffect(() => {
    if (!driverPosition) return;
    const target = { lat: driverPosition.lat, lng: driverPosition.lng };
    const from = shownRef.current;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);

    if (!from || reduceMotion) {
      show(target);
      if (followRef.current) moveCamera(framingForMode(target, passengersRef.current, focusModeRef.current), 0);
      return;
    }
    if (followRef.current) moveCamera(framingForMode(target, passengersRef.current, focusModeRef.current), GLIDE_MS);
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

  // If the driver focused a specific passenger who has since been picked up, return to showing all.
  useEffect(() => {
    if (focusMode.kind === 'passenger' && !passengers.some((p) => p.userId === focusMode.userId)) {
      const next: FocusMode = { kind: 'all' };
      focusModeRef.current = next;
      setFocusMode(next);
    }
  }, [passengers, focusMode]);

  useEffect(() => {
    if (ready && followRef.current) {
      moveCamera(framingForMode(shownRef.current, passengers, focusModeRef.current), reduceMotion ? 0 : 500);
    }
  }, [passengers, reduceMotion, ready]);

  const onRegionWillChange = useCallback(({ nativeEvent }: { nativeEvent: { userInteraction: boolean } }) => {
    if (!nativeEvent.userInteraction) return;
    followRef.current = false;
    setFollowing(false);
  }, []);
  const onStyleLoaded = useCallback(() => setReady(true), []);

  function focusOn(mode: FocusMode) {
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    moveCamera(framingForMode(shownRef.current ?? driverPosition, passengersRef.current, mode), reduceMotion ? 0 : 500);
  }

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearestId = nearest?.passenger.userId ?? null;
  const focusedId = focusMode.kind === 'passenger' ? focusMode.userId : null;
  const nearestLabel = nearest ? labels[nearest.passenger.userId] ?? nearest.passenger.name : null;
  const showAllButton = (focusMode.kind !== 'all' || !following) && passengers.length > 1;

  // Render nearest and focused passengers last so their name pills sit above other markers.
  const orderedPassengers = useMemo(() => {
    const rank = (userId: string) => {
      if (userId === focusedId) return 2;
      if (userId === nearestId) return 1;
      return 0;
    };
    return [...passengers].sort((a, b) => rank(a.userId) - rank(b.userId));
  }, [passengers, nearestId, focusedId]);

  return (
    <MapFrame near={false} height={height}>
      <Map
        style={styles.fill}
        mapStyle={MAP_STYLE}
        logo={false}
        compass={false}
        attributionPosition={{ bottom: 8, right: 8 }}
        dragPan
        onRegionWillChange={onRegionWillChange}
        onDidFinishLoadingStyle={onStyleLoaded}
      >
        <Camera ref={cameraRef} initialViewState={{ center: CARACAS, zoom: 15 }} />
        {orderedPassengers.map((p) => {
          const isNearest = p.userId === nearestId;
          const isFocused = p.userId === focusedId;
          const label = labels[p.userId] ?? p.name;
          const dist = driverPosition ? formatDistance(distanceMeters(driverPosition, p)) : null;
          const showDistance = (isNearest || isFocused) && dist !== null;
          const displayText = showDistance ? `${label} · ${dist}` : label;

          return (
            <Marker key={p.userId} id={`passenger-${p.userId}`} lngLat={[p.lng, p.lat]} anchor="bottom">
              <Pressable
                onPress={() => focusOn({ kind: 'passenger', userId: p.userId })}
                accessibilityRole="button"
                accessibilityLabel={showDistance ? `Pasajero ${p.name}, a ${dist}` : `Pasajero ${p.name}`}
                style={styles.passengerMarker}
              >
                <View
                  style={[
                    styles.passengerPill,
                    isNearest ? styles.passengerPillNearest : isFocused ? styles.passengerPillFocused : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.passengerName,
                      isNearest ? styles.passengerNameNearest : isFocused ? styles.passengerNameFocused : null,
                    ]}
                    numberOfLines={1}
                  >
                    {displayText}
                  </Text>
                </View>
                <View
                  style={[
                    styles.passengerTail,
                    isNearest ? styles.passengerTailNearest : null,
                  ]}
                />
                <View
                  style={[
                    styles.passengerDot,
                    isNearest ? styles.passengerDotNearest : isFocused ? styles.passengerDotFocused : null,
                  ]}
                />
              </Pressable>
            </Marker>
          );
        })}
        {shown && (
          <Marker id="driver" lngLat={[shown.lng, shown.lat]} anchor="bottom">
            <View style={styles.pin} accessibilityLabel="Tu ubicación">
              <Logo width={PIN_WIDTH} color={colors.primary} cutout={colors.white} labeled={false} />
            </View>
          </Marker>
        )}
      </Map>
      {!hasAnyPosition && (
        <View style={styles.overlay} pointerEvents="none">
          <Text style={styles.overlayText}>Esperando ubicaciones…</Text>
        </View>
      )}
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
              {`Más cercano: ${nearestLabel} · ${formatDistance(nearest.distanceMeters)}`}
            </Text>
          </Pressable>
        </View>
      ) : (
        hasAnyPosition &&
        !following && (
          <Pressable
            onPress={() => focusOn({ kind: 'all' })}
            accessibilityRole="button"
            style={[styles.recenter, styles.recenterSolo]}
          >
            <Text style={styles.recenterText}>Centrar mapa</Text>
          </Pressable>
        )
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
  controls: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    right: 12,
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 8,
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
  recenterSolo: { position: 'absolute', bottom: 12, left: 12 },
  recenterText: { fontFamily: fonts.bold, fontSize: 15, color: colors.white },
});
