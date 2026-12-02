import { Camera, Map, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { Logo, logoHeightForWidth } from '../ui/logo';
import { colors, fonts } from '../ui/theme';
import { framingFor, framingForMany, type Framing } from './framing';
import { MapFrame } from './map-frame';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { formatDistance, nearestPassenger, type LatLng } from './proximity';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
const FIT_PADDING = { top: 64, bottom: 48, left: 40, right: 40 };
const GLIDE_MS = 1_800;
const PIN_WIDTH = 52;
const PIN_HEIGHT = logoHeightForWidth(PIN_WIDTH);
const CARACAS: [number, number] = [-66.9146, 10.5061];

export function NativePassengersMap({ driverPosition, passengers, height = DEFAULT_MAP_HEIGHT }: PassengersMapProps) {
  const cameraRef = useRef<CameraRef>(null);
  const reduceMotion = useReducedMotion();
  const [ready, setReady] = useState(false);
  const [shown, setShown] = useState<LatLng | null>(null);
  const shownRef = useRef<LatLng | null>(null);
  const frameRef = useRef<number | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<'all' | 'nearest'>('all');
  const [focusMode, setFocusMode] = useState<'all' | 'nearest'>('all');
  const passengersRef = useRef(passengers);
  passengersRef.current = passengers;

  function framingForMode(driver: LatLng | null, list: ReadonlyArray<PassengerMarker>, mode: 'all' | 'nearest'): Framing | null {
    const nearest = mode === 'nearest' ? nearestPassenger(driver, list) : null;
    if (driver && nearest) return framingFor(driver, nearest.passenger);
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

  function focusOn(mode: 'all' | 'nearest') {
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    moveCamera(framingForMode(shownRef.current ?? driverPosition, passengersRef.current, mode), reduceMotion ? 0 : 500);
  }

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearest = nearestPassenger(driverPosition, passengers);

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
        {passengers.map((p) => (
          <Marker key={p.userId} id={`passenger-${p.userId}`} lngLat={[p.lng, p.lat]} anchor="bottom">
            <View style={styles.passengerMarker} accessibilityLabel={`Pasajero ${p.name}`}>
              <View style={styles.passengerPill}>
                <Text style={styles.passengerName} numberOfLines={1}>
                  {p.name.split(' ')[0]}
                </Text>
              </View>
              <View style={styles.passengerDot} />
            </View>
          </Marker>
        ))}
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
  pin: { width: PIN_WIDTH, height: PIN_HEIGHT, alignItems: 'center', justifyContent: 'flex-end' },
  passengerMarker: { alignItems: 'center' },
  passengerPill: {
    backgroundColor: colors.dark,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
    marginBottom: 3,
  },
  passengerName: { fontFamily: fonts.bold, fontSize: 11, color: colors.white, maxWidth: 90 },
  passengerDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.primary,
    borderWidth: 3,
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
  },
  nearestText: { fontFamily: fonts.bold, fontSize: 13, color: colors.white },
  btnPressed: { opacity: 0.85 },
  recenter: {
    backgroundColor: colors.dark,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  recenterSolo: { position: 'absolute', bottom: 12, alignSelf: 'center' },
  recenterText: { fontFamily: fonts.regular, fontSize: 13, color: colors.background },
});
