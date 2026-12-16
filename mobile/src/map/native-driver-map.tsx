import { Camera, GeoJSONSource, Images, Layer, Map, type CameraRef } from '@maplibre/maplibre-react-native';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { bearingDegrees } from '../location/heading';
import { useSmoothedAngle } from '../location/use-smoothed-heading';
import { colors, fonts } from '../ui/theme';
import type { DriverMapProps } from './driver-map';
import { framingFor, type Framing } from './framing';
import { MapFrame } from './map-frame';
import {
  DRIVER_ICON_SIZE_EXPRESSION,
  MARKER_IMAGE_IDS,
  PASSENGER_ICON_SIZE_EXPRESSION,
  singlePointGeoJson,
} from './map-markers';
import { RHEO_MAP_STYLE_JSON } from './map-style';
import type { LatLng } from './proximity';

const MAP_HEIGHT = 320;
const FIT_PADDING = { top: 64, bottom: 56, left: 44, right: 44 };
/** Glide time between two GPS fixes; close to the driver's send interval so the pin never stops. */
const GLIDE_MS = 1_000;
const FOCUS_ANIMATION_MS = 650;
const CARACAS: [number, number] = [-66.9146, 10.5061];
const INITIAL_VIEW_STATE = { center: CARACAS, zoom: 15 } as const;

const MemoLayer = memo(Layer);

const SELF_LAYER_LAYOUT = {
  'icon-image': [
    'case',
    ['==', ['get', 'hasHeading'], true],
    MARKER_IMAGE_IDS.passenger,
    MARKER_IMAGE_IDS.passengerDot,
  ],
  'icon-size': PASSENGER_ICON_SIZE_EXPRESSION as unknown as number,
  'icon-rotate': ['get', 'heading'],
  'icon-rotation-alignment': 'map',
  'icon-pitch-alignment': 'map',
  'icon-anchor': 'center',
  'icon-allow-overlap': true,
  'icon-ignore-placement': true,
} as const;

const DRIVER_LAYER_LAYOUT = {
  'icon-image': MARKER_IMAGE_IDS.driver,
  'icon-size': DRIVER_ICON_SIZE_EXPRESSION as unknown as number,
  'icon-rotate': ['get', 'heading'],
  'icon-rotation-alignment': 'map',
  'icon-pitch-alignment': 'map',
  'icon-anchor': 'center',
  'icon-allow-overlap': true,
  'icon-ignore-placement': true,
} as const;

const SELF_ICON_LAYER = <MemoLayer id="self-icon" type="symbol" layout={SELF_LAYER_LAYOUT as never} />;

/* eslint-disable @typescript-eslint/no-require-imports */
const MAP_IMAGES = {
  [MARKER_IMAGE_IDS.driver]: require('../../assets/driver-marker.png'),
  [MARKER_IMAGE_IDS.passenger]: require('../../assets/passenger-marker.png'),
  [MARKER_IMAGE_IDS.passengerDot]: require('../../assets/passenger-dot.png'),
};
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * Native live map (MapLibre, needs a development build; loaded through driver-map.tsx). Mirrors
 * driver-map.web.tsx: both icons render as GPU symbol layers (zero pan delay, native gyro rotation,
 * and zoom-capped scaling for long routes), the driver glides between fixes, and the camera keeps
 * driver and passenger in view until the user pans.
 */
export function NativeDriverMap({
  position,
  stale,
  near,
  self,
  selfHeading = null,
  height = MAP_HEIGHT,
}: DriverMapProps) {
  const cameraRef = useRef<CameraRef>(null);
  const reduceMotion = useReducedMotion();
  // Android drops camera calls until the style has loaded, and the server replays the driver's last
  // position the moment the passenger connects, so the first framing is redone once the map is ready.
  const [ready, setReady] = useState(false);
  // Where the driver is drawn right now (it trails `position` while gliding).
  const [shown, setShown] = useState<LatLng | null>(null);
  const shownRef = useRef<LatLng | null>(null);
  const [driverHeading, setDriverHeading] = useState<number>(0);
  const smoothDriverHeading = useSmoothedAngle(driverHeading, 250, reduceMotion) ?? 0;
  const frameRef = useRef<number | null>(null);
  const animatingUntilRef = useRef(0);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const selfRef = useRef(self);
  selfRef.current = self;

  function show(point: LatLng) {
    shownRef.current = point;
    setShown(point);
  }

  function moveCamera(framing: Framing, duration: number, easing: 'linear' | 'ease' = 'ease') {
    const camera = cameraRef.current;
    if (!camera) return;
    if (easing === 'ease' && duration > 0) {
      animatingUntilRef.current = Date.now() + duration;
    }
    if ('bounds' in framing) {
      camera.fitBounds(framing.bounds, { padding: FIT_PADDING, duration, easing, bearing: 0 });
    } else {
      camera.easeTo({ center: framing.center, zoom: framing.zoom, bearing: 0, duration, easing });
    }
  }

  // Glide the driver icon to each new fix; the camera follows with the same duration so both stay in step.
  useEffect(() => {
    if (!position) return;
    const target = { lat: position.lat, lng: position.lng };
    const from = shownRef.current;

    if (typeof position.heading === 'number' && Number.isFinite(position.heading)) {
      setDriverHeading(position.heading);
    } else if (from) {
      const movedBearing = bearingDegrees(from, target);
      if (movedBearing !== null) setDriverHeading(movedBearing);
    }

    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);

    if (!from || reduceMotion) {
      show(target);
      if (followRef.current && Date.now() >= animatingUntilRef.current) {
        moveCamera(framingFor(target, selfRef.current), 0, 'linear');
      }
      return;
    }
    if (followRef.current && Date.now() >= animatingUntilRef.current) {
      moveCamera(framingFor(target, selfRef.current), GLIDE_MS, 'linear');
    }
    const startedAt = Date.now();
    const step = () => {
      const t = Math.min(1, (Date.now() - startedAt) / GLIDE_MS);
      show({ lat: from.lat + (target.lat - from.lat) * t, lng: from.lng + (target.lng - from.lng) * t });
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [position, reduceMotion]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  // Re-frame when the passenger moves (the driver may be standing still between two fixes) and once
  // the map is ready (camera moves sent before that were dropped).
  useEffect(() => {
    if (!ready || !followRef.current || Date.now() < animatingUntilRef.current) return;
    if (shownRef.current) {
      moveCamera(framingFor(shownRef.current, self), reduceMotion ? 0 : 500, 'ease');
    } else if (self) {
      moveCamera({ center: [self.lng, self.lat], zoom: 15 }, reduceMotion ? 0 : 500, 'ease');
    }
  }, [self, reduceMotion, ready]);

  // Stable, so the memoized Map does not re-render on every glide frame.
  const onRegionWillChange = useCallback(({ nativeEvent }: { nativeEvent: { userInteraction: boolean } }) => {
    if (!nativeEvent.userInteraction) return;
    animatingUntilRef.current = 0;
    followRef.current = false;
    setFollowing(false);
  }, []);
  const onStyleLoaded = useCallback(() => setReady(true), []);

  function recenter() {
    followRef.current = true;
    setFollowing(true);
    if (shownRef.current) {
      moveCamera(framingFor(shownRef.current, selfRef.current), reduceMotion ? 0 : FOCUS_ANIMATION_MS, 'ease');
    }
  }

  const driverLayerPaint = useMemo(() => ({ 'icon-opacity': stale ? 0.45 : 1 }), [stale]);
  const driverIconLayer = useMemo(
    () => <MemoLayer id="driver-icon" type="symbol" layout={DRIVER_LAYER_LAYOUT as never} paint={driverLayerPaint} />,
    [driverLayerPaint],
  );

  const selfGeoJson = useMemo(
    () =>
      singlePointGeoJson(self, {
        heading: selfHeading ?? 0,
        hasHeading: selfHeading !== null,
      }),
    [self, selfHeading],
  );

  const driverGeoJson = useMemo(
    () =>
      singlePointGeoJson(shown, {
        heading: smoothDriverHeading,
      }),
    [shown, smoothDriverHeading],
  );

  return (
    <MapFrame near={near} height={height}>
      <Map
        style={styles.fill}
        mapStyle={RHEO_MAP_STYLE_JSON}
        logo={false}
        compass={false}
        attribution={false}
        // Explicit on purpose: on Android the map only claims the touch from the parent ScrollView
        // (requestDisallowInterceptTouchEvent) when this prop was actually set; left unset, a vertical
        // drag on the map scrolls the sheet instead of panning the map.
        dragPan
        touchPitch={false}
        onRegionWillChange={onRegionWillChange}
        onDidFinishLoadingStyle={onStyleLoaded}
      >
        <Images images={MAP_IMAGES} />
        <Camera ref={cameraRef} initialViewState={INITIAL_VIEW_STATE} />
        {ready && (
          <GeoJSONSource id="self-source" data={selfGeoJson}>
            {SELF_ICON_LAYER}
          </GeoJSONSource>
        )}
        {ready && (
          <GeoJSONSource id="driver-source" data={driverGeoJson}>
            {driverIconLayer}
          </GeoJSONSource>
        )}
      </Map>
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
