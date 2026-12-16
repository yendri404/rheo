import { Camera, GeoJSONSource, Images, Layer, Map, type CameraRef, type MapRef } from '@maplibre/maplibre-react-native';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { bearingDegrees } from '../location/heading';
import { createDrivingHeadingTracker } from '../location/driving-heading';
import { useSmoothedAngle, useSmoothedHeadingMap } from '../location/use-smoothed-heading';
import { CompassButton } from '../ui/compass-button';
import { colors, fonts } from '../ui/theme';
import { predictGlidePosition, type LinearGlide } from './camera-transition';
import { formatDuration, routeBearingAtPosition, routeToGeoJson, snapPositionToRoute, trimRouteToDriver } from './driving-route';
import {
  framingFor,
  framingForMany,
  NAV_ZOOM,
  navigationPadding,
  safeViewportPadding,
  type FitPadding,
  type Framing,
} from './framing';
import { MapFrame } from './map-frame';
import {
  DRIVER_ICON_SIZE_EXPRESSION,
  MARKER_IMAGE_IDS,
  PASSENGER_ICON_SIZE_EXPRESSION,
  PASSENGER_TEXT_SIZE_EXPRESSION,
  singlePointGeoJson,
} from './map-markers';
import { RHEO_MAP_STYLE_JSON } from './map-style';
import { buildPassengerLabels } from './passenger-label';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { distanceMeters, formatDistance, nearestPassenger, type LatLng } from './proximity';
import {
  createRoadCandidateCache,
  DRIVABLE_ROAD_LAYER_IDS,
  extractRoadCandidates,
  sameLatLng,
  searchRadiusPixels,
  snapToNearestRoad,
  type GeoJsonFeatureLike,
  type StreetSnapResult,
} from './road-snap';
import { useDrivingRoute } from './use-driving-route';

const DEFAULT_MAP_HEIGHT = 420;
const GLIDE_MS = 1_000;
const FOCUS_ANIMATION_MS = 650;
const CARACAS: [number, number] = [-66.9146, 10.5061];
const INITIAL_VIEW_STATE = { center: CARACAS, zoom: 15 } as const;
/** Minimum displacement before re-running native `queryRenderedFeatures` when cached roads already snapped. */
const ROAD_QUERY_MIN_MOVE_METERS = 15;

const MemoLayer = memo(Layer);

const ROUTE_LINE_LAYOUT = { 'line-join': 'round', 'line-cap': 'round' } as const;
const ROUTE_CASING_PAINT = { 'line-color': colors.primary, 'line-width': 8, 'line-opacity': 0.5 } as const;
const ROUTE_LINE_PAINT = { 'line-color': colors.primaryLight, 'line-width': 5.5, 'line-opacity': 0.85 } as const;
const PASSENGERS_HITBOX = { top: 28, right: 28, bottom: 28, left: 28 } as const;

const PASSENGER_ICONS_LAYOUT = {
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
  'symbol-sort-key': ['get', 'sortKey'],
} as const;

const PASSENGER_TAILS_LAYOUT = {
  'icon-image': [
    'match',
    ['get', 'tier'],
    'selected',
    MARKER_IMAGE_IDS.tailSelected,
    MARKER_IMAGE_IDS.tailOther,
  ],
  'icon-anchor': 'bottom',
  'icon-offset': [0, -15],
  'icon-allow-overlap': true,
  'icon-ignore-placement': true,
  'symbol-sort-key': ['get', 'sortKey'],
} as const;

const PASSENGER_LABELS_LAYOUT = {
  'icon-image': [
    'match',
    ['get', 'tier'],
    'selected',
    MARKER_IMAGE_IDS.pillSelected,
    'nearest',
    MARKER_IMAGE_IDS.pillNearest,
    MARKER_IMAGE_IDS.pillOther,
  ],
  'icon-text-fit': 'both',
  'icon-text-fit-padding': [5, 11, 5, 11],
  'icon-allow-overlap': true,
  'icon-ignore-placement': true,
  'text-field': ['get', 'displayText'],
  'text-font': ['Noto Sans Bold'],
  'text-size': PASSENGER_TEXT_SIZE_EXPRESSION as unknown as number,
  'text-anchor': 'bottom',
  'text-offset': [0, -2.0],
  'text-allow-overlap': true,
  'text-ignore-placement': true,
  'symbol-sort-key': ['get', 'sortKey'],
} as const;

const PASSENGER_LABELS_PAINT = {
  'text-color': ['match', ['get', 'tier'], 'selected', colors.dark, colors.white],
} as const;

const DRIVER_ICON_LAYOUT = {
  'icon-image': MARKER_IMAGE_IDS.driver,
  'icon-size': DRIVER_ICON_SIZE_EXPRESSION as unknown as number,
  'icon-rotate': ['get', 'heading'],
  'icon-rotation-alignment': 'map',
  'icon-pitch-alignment': 'map',
  'icon-anchor': 'center',
  'icon-allow-overlap': true,
  'icon-ignore-placement': true,
} as const;

const ROUTE_LAYERS = [
  <MemoLayer
    key="casing"
    id="driving-route-casing"
    type="line"
    layout={ROUTE_LINE_LAYOUT as never}
    paint={ROUTE_CASING_PAINT as never}
  />,
  <MemoLayer
    key="line"
    id="driving-route-line"
    type="line"
    layout={ROUTE_LINE_LAYOUT as never}
    paint={ROUTE_LINE_PAINT as never}
  />,
];

const PASSENGER_LAYERS = [
  <MemoLayer key="icons" id="passenger-icons" type="symbol" layout={PASSENGER_ICONS_LAYOUT as never} />,
  <MemoLayer key="tails" id="passenger-tails" type="symbol" layout={PASSENGER_TAILS_LAYOUT as never} />,
  <MemoLayer
    key="labels"
    id="passenger-labels"
    type="symbol"
    layout={PASSENGER_LABELS_LAYOUT as never}
    paint={PASSENGER_LABELS_PAINT as never}
  />,
];

const DRIVER_ICON_LAYER = <MemoLayer id="driver-icon" type="symbol" layout={DRIVER_ICON_LAYOUT as never} />;

/* eslint-disable @typescript-eslint/no-require-imports */
const MAP_IMAGES = {
  [MARKER_IMAGE_IDS.driver]: require('../../assets/driver-marker.png'),
  [MARKER_IMAGE_IDS.passenger]: require('../../assets/passenger-marker.png'),
  [MARKER_IMAGE_IDS.passengerDot]: require('../../assets/passenger-dot.png'),
  [MARKER_IMAGE_IDS.pillSelected]: require('../../assets/passenger-pill-selected.png'),
  [MARKER_IMAGE_IDS.pillNearest]: require('../../assets/passenger-pill-nearest.png'),
  [MARKER_IMAGE_IDS.pillOther]: require('../../assets/passenger-pill-other.png'),
  [MARKER_IMAGE_IDS.tailSelected]: require('../../assets/passenger-tail-selected.png'),
  [MARKER_IMAGE_IDS.tailOther]: require('../../assets/passenger-tail-other.png'),
};
/* eslint-enable @typescript-eslint/no-require-imports */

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
  driverHeading = null,
  passengers,
  height = DEFAULT_MAP_HEIGHT,
  fullBleed = false,
  topOverlay,
  bottomAction,
  fetchRoute,
  onRoutePoseChange,
  onTargetPassengerChange,
}: PassengersMapProps) {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapRef>(null);
  const cameraRef = useRef<CameraRef>(null);
  const reduceMotion = useReducedMotion();
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  readyRef.current = ready;
  const [shown, setShown] = useState<LatLng | null>(null);
  const shownRef = useRef<LatLng | null>(null);
  const [movementHeading, setMovementHeading] = useState<number>(0);
  const movementHeadingRef = useRef(0);
  const driverHeadingRef = useRef(driverHeading);
  driverHeadingRef.current = driverHeading;
  const frameRef = useRef<number | null>(null);
  const glideRef = useRef<LinearGlide | null>(null);
  const animatingUntilRef = useRef(0);
  const transitionEndAtRef = useRef(0);
  const transitionModeRef = useRef<FocusMode>('all');
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<FocusMode>('all');
  const [focusMode, setFocusMode] = useState<FocusMode>('all');
  const selectedUserIdRef = useRef<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const alignToRouteRef = useRef(false);
  const [alignToRoute, setAlignToRoute] = useState(false);
  const roadCacheRef = useRef(createRoadCandidateCache());
  const lastRoadQueryPosRef = useRef<LatLng | null>(null);
  const [streetSnap, setStreetSnap] = useState<StreetSnapResult | null>(null);
  const streetSnapRef = useRef<StreetSnapResult | null>(null);
  const snapRequestIdRef = useRef(0);
  const drivingHeadingRef = useRef(createDrivingHeadingTracker());
  const driverPositionRef = useRef(driverPosition);
  driverPositionRef.current = driverPosition;
  const routeSnappedPositionRef = useRef<LatLng | null>(null);
  const lastEmittedPoseRef = useRef<{ lat: number | null; lng: number | null; heading: number | null }>({
    lat: null,
    lng: null,
    heading: null,
  });
  const effectiveDriverHeadingRef = useRef(0);
  const passengersRef = useRef(passengers);
  passengersRef.current = passengers;
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
  const mapSizeRef = useRef(mapSize);
  mapSizeRef.current = mapSize;
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);
  const [bottomOverlayHeight, setBottomOverlayHeight] = useState(0);

  const bottomOffset = (fullBleed ? insets.bottom : 0) + 12;
  const fallbackTop = topOverlay ? Math.round(insets.top) + 152 : fullBleed ? Math.round(insets.top) + 16 : 16;
  const fallbackBottom = (bottomAction ? 178 : 112) + bottomOffset;

  const paddingByMode = useMemo<Record<FocusMode, FitPadding>>(() => {
    const base = {
      mapWidth: mapSize.width,
      mapHeight: mapSize.height,
      topOverlayHeight: topOverlay ? (topOverlayHeight > 0 ? topOverlayHeight : fallbackTop) : 0,
      bottomOverlayHeight: bottomOverlayHeight > 0 ? bottomOverlayHeight + bottomOffset : fallbackBottom,
    };
    return {
      all: safeViewportPadding({ ...base, mode: 'all' }),
      selected: safeViewportPadding({ ...base, mode: 'selected' }),
    };
  }, [mapSize.width, mapSize.height, topOverlay, topOverlayHeight, fallbackTop, bottomOverlayHeight, bottomOffset, fallbackBottom]);
  const paddingByModeRef = useRef<Record<FocusMode, FitPadding>>(paddingByMode);
  paddingByModeRef.current = paddingByMode;
  const navPadding = useMemo<FitPadding>(
    () =>
      navigationPadding({
        mapHeight: mapSize.height,
        bottomOverlayHeight: bottomOverlayHeight > 0 ? bottomOverlayHeight + bottomOffset : fallbackBottom,
      }),
    [mapSize.height, bottomOverlayHeight, bottomOffset, fallbackBottom],
  );
  const navPaddingRef = useRef<FitPadding>(navPadding);
  navPaddingRef.current = navPadding;

  const labels = useMemo(() => buildPassengerLabels(passengers), [passengers]);
  const nearest = useMemo(() => nearestPassenger(driverPosition, passengers), [driverPosition, passengers]);
  const selectedPassenger = useMemo(
    () => resolveSelectedPassenger(driverPosition, passengers, selectedUserId),
    [driverPosition, passengers, selectedUserId],
  );
  const targetPassengerId = selectedPassenger?.userId ?? null;
  const onTargetPassengerChangeRef = useRef(onTargetPassengerChange);
  onTargetPassengerChangeRef.current = onTargetPassengerChange;

  useEffect(() => {
    onTargetPassengerChangeRef.current?.(targetPassengerId);
  }, [targetPassengerId]);

  useEffect(() => () => {
    onTargetPassengerChangeRef.current?.(null);
  }, []);
  const routeTarget = useMemo(
    () =>
      selectedPassenger
        ? { userId: selectedPassenger.userId, lat: selectedPassenger.lat, lng: selectedPassenger.lng }
        : null,
    [selectedPassenger],
  );
  const { route: drivingRoute, targetUserId: routeTargetUserId } = useDrivingRoute(driverPosition, routeTarget, fetchRoute);
  const drivingRouteRef = useRef(drivingRoute);
  drivingRouteRef.current = drivingRoute;
  const routeSnappedPosition = useMemo(
    () => snapPositionToRoute(drivingRoute, driverPosition),
    [drivingRoute, driverPosition],
  );
  routeSnappedPositionRef.current = routeSnappedPosition;

  async function runStreetSnap(pos: (LatLng & { accuracy?: number | null }) | null) {
    const reqId = ++snapRequestIdRef.current;
    if (!pos) return;
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    try {
      const lastQueried = lastRoadQueryPosRef.current;
      const shouldQueryMap =
        streetSnapRef.current === null ||
        lastQueried === null ||
        distanceMeters(lastQueried, pos) >= ROAD_QUERY_MIN_MOVE_METERS;
      if (shouldQueryMap) {
        const [pt, zoom] = await Promise.all([map.project([pos.lng, pos.lat]), map.getZoom()]);
        if (snapRequestIdRef.current !== reqId) return;
        const radiusPx = searchRadiusPixels(pos.lat, zoom);
        const { width, height: h } = mapSizeRef.current;
        if (
          width > 0 &&
          h > 0 &&
          pt[0] >= -radiusPx &&
          pt[0] <= width + radiusPx &&
          pt[1] >= -radiusPx &&
          pt[1] <= h + radiusPx
        ) {
          const features = (await map.queryRenderedFeatures(
            [
              [pt[0] - radiusPx, pt[1] - radiusPx],
              [pt[0] + radiusPx, pt[1] + radiusPx],
            ],
            { layers: [...DRIVABLE_ROAD_LAYER_IDS] },
          )) as unknown as GeoJsonFeatureLike[];
          if (snapRequestIdRef.current !== reqId) return;
          const extracted = extractRoadCandidates(features);
          if (extracted.length > 0) {
            roadCacheRef.current.add(extracted, pos);
            lastRoadQueryPosRef.current = { lat: pos.lat, lng: pos.lng };
          }
        }
      }
      const next = snapToNearestRoad(roadCacheRef.current.values(), pos, {
        travelHeading: drivingHeadingRef.current.travelHeading(),
        accuracy: pos.accuracy ?? null,
        previous: streetSnapRef.current,
      });
      if (snapRequestIdRef.current !== reqId) return;
      streetSnapRef.current = next;
      setStreetSnap((prev) => (sameLatLng(prev?.position ?? null, next?.position ?? null) ? prev : next));
    } catch {
      // Native bridge calls can reject during teardown or style reload; keep current position safely.
    }
  }
  const runStreetSnapRef = useRef(runStreetSnap);
  runStreetSnapRef.current = runStreetSnap;

  useEffect(() => () => {
    snapRequestIdRef.current += 1;
    roadCacheRef.current.clear();
    lastRoadQueryPosRef.current = null;
    drivingHeadingRef.current.reset();
  }, []);

  useEffect(() => {
    drivingHeadingRef.current.onPosition(driverPosition, Date.now());
  }, [driverPosition]);

  const isOnDrivingRoute = routeSnappedPosition !== null;
  useEffect(() => {
    if (!driverPosition || isOnDrivingRoute) {
      snapRequestIdRef.current += 1;
      streetSnapRef.current = null;
      setStreetSnap((prev) => (prev === null ? prev : null));
      return;
    }
    if (!ready) return;
    void runStreetSnap(driverPosition);
  }, [driverPosition, isOnDrivingRoute, ready]);

  const effectiveSnappedPosition = useMemo(
    () => routeSnappedPosition ?? streetSnap?.position ?? null,
    [routeSnappedPosition, streetSnap],
  );
  const displayDriverPosition = effectiveSnappedPosition ?? driverPosition;
  const displayDriverPositionRef = useRef(displayDriverPosition);
  displayDriverPositionRef.current = displayDriverPosition;

  function resolveDriverHeadingFor(point: LatLng | null, aligned: boolean): number {
    const routeHeading = routeBearingAtPosition(drivingRouteRef.current, point);
    const streetHeading =
      streetSnapRef.current && drivingHeadingRef.current.travelHeading() !== null
        ? streetSnapRef.current.roadBearing
        : null;
    return drivingHeadingRef.current.resolve({
      routeRoadHeading: routeHeading,
      streetRoadHeading: streetHeading,
      alignToRoute: aligned,
      rawCompass: driverHeadingRef.current,
      movementHeading: movementHeadingRef.current,
      nowMs: Date.now(),
    }).heading;
  }

  function clearTransitionTimer() {
    if (transitionTimerRef.current !== null) {
      clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  }

  function cancelCameraTransition() {
    clearTransitionTimer();
    transitionEndAtRef.current = 0;
    animatingUntilRef.current = 0;
  }

  function framingForMode(
    driver: LatLng | null,
    list: ReadonlyArray<PassengerMarker>,
    mode: FocusMode,
    activeSelectedUserId: string | null,
  ): Framing | null {
    if (alignToRouteRef.current && driver) {
      return { center: [driver.lng, driver.lat], zoom: NAV_ZOOM };
    }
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

  function moveCamera(
    framing: Framing | null,
    duration: number,
    easing: 'linear' | 'ease' = 'ease',
    mode: FocusMode = focusModeRef.current,
    bearingOverride?: number,
  ) {
    const camera = cameraRef.current;
    if (!camera || !framing) return;
    if (easing === 'ease' && duration > 0) {
      animatingUntilRef.current = Date.now() + duration;
    }
    const padding = alignToRouteRef.current ? navPaddingRef.current : paddingByModeRef.current[mode];
    const bearing = bearingOverride ?? (alignToRouteRef.current ? effectiveDriverHeadingRef.current : 0);
    if ('bounds' in framing) {
      camera.fitBounds(framing.bounds, { padding, duration, easing, bearing });
    } else {
      camera.easeTo({ center: framing.center, zoom: framing.zoom, bearing, padding, duration, easing });
    }
  }

  function startCameraTransition(
    duration: number,
    mode: FocusMode = focusModeRef.current,
    activeSelectedUserId: string | null = selectedUserIdRef.current,
    bearingOverride?: number,
  ): boolean {
    clearTransitionTimer();
    const fallback = shownRef.current ?? displayDriverPositionRef.current ?? driverPositionRef.current;
    if (duration <= 0) {
      transitionEndAtRef.current = 0;
      animatingUntilRef.current = 0;
      const framing = framingForMode(fallback, passengersRef.current, mode, activeSelectedUserId);
      if (!framing) return false;
      moveCamera(framing, 0, 'linear', mode, bearingOverride);
      return true;
    }
    const now = Date.now();
    const endAt = now + duration;
    // Aim the easeTo directly at where the gliding driver marker will be when the zoom finishes.
    const predictedAnchor = predictGlidePosition(glideRef.current, endAt, fallback);
    const framing = framingForMode(predictedAnchor, passengersRef.current, mode, activeSelectedUserId);
    if (!framing) return false;
    const targetBearing =
      bearingOverride ?? (alignToRouteRef.current ? resolveDriverHeadingFor(predictedAnchor, true) : 0);
    transitionEndAtRef.current = endAt;
    transitionModeRef.current = mode;
    moveCamera(framing, duration, 'ease', mode, targetBearing);
    transitionTimerRef.current = setTimeout(() => {
      transitionTimerRef.current = null;
      transitionEndAtRef.current = 0;
      animatingUntilRef.current = 0;
      if (!followRef.current || !readyRef.current) return;
      const glide = glideRef.current;
      if (!glide) return;
      const remaining = glide.startedAt + glide.durationMs - Date.now();
      if (remaining > 16) {
        moveCamera(
          framingForMode(glide.target, passengersRef.current, focusModeRef.current, selectedUserIdRef.current),
          remaining,
          'linear',
        );
      } else {
        moveCamera(
          framingForMode(shownRef.current ?? glide.target, passengersRef.current, focusModeRef.current, selectedUserIdRef.current),
          0,
          'linear',
        );
      }
    }, duration);
    return true;
  }

  useEffect(() => {
    if (!displayDriverPosition) return;
    const target = { lat: displayDriverPosition.lat, lng: displayDriverPosition.lng };
    const from = shownRef.current;
    if (from) {
      const movedBearing = bearingDegrees(from, target);
      if (movedBearing !== null) {
        movementHeadingRef.current = movedBearing;
        setMovementHeading(movedBearing);
      }
    }
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);

    if (!from || reduceMotion) {
      glideRef.current = null;
      show(target);
      if (followRef.current && Date.now() >= animatingUntilRef.current) {
        moveCamera(framingForMode(target, passengersRef.current, focusModeRef.current, selectedUserIdRef.current), 0, 'linear');
      }
      return;
    }
    const startedAt = Date.now();
    glideRef.current = { from, target, startedAt, durationMs: GLIDE_MS };
    if (followRef.current) {
      const remainingTransition = transitionEndAtRef.current - startedAt;
      if (remainingTransition > 50) {
        // A zoom/focus transition is still running: retarget it smoothly to where the new glide
        // will be at transition end so the camera finishes right on the moving driver.
        const predicted = predictGlidePosition(glideRef.current, transitionEndAtRef.current, target);
        const targetBearing = alignToRouteRef.current ? resolveDriverHeadingFor(predicted, true) : 0;
        moveCamera(
          framingForMode(predicted, passengersRef.current, transitionModeRef.current, selectedUserIdRef.current),
          remainingTransition,
          'ease',
          transitionModeRef.current,
          targetBearing,
        );
      } else if (startedAt >= animatingUntilRef.current) {
        moveCamera(
          framingForMode(target, passengersRef.current, focusModeRef.current, selectedUserIdRef.current),
          GLIDE_MS,
          'linear',
        );
      }
    }
    const step = () => {
      const t = Math.min(1, (Date.now() - startedAt) / GLIDE_MS);
      show({ lat: from.lat + (target.lat - from.lat) * t, lng: from.lng + (target.lng - from.lng) * t });
      if (t < 1) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        glideRef.current = null;
        frameRef.current = null;
      }
    };
    frameRef.current = requestAnimationFrame(step);
  }, [displayDriverPosition, reduceMotion]);

  useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    cancelCameraTransition();
    glideRef.current = null;
  }, []);

  // Once the selected passenger is picked up, clear the manual selection so the route
  // automatically recalculates to the next closest passenger and smoothly re-frames.
  useEffect(() => {
    if (selectedUserId !== null && !passengers.some((p) => p.userId === selectedUserId)) {
      selectedUserIdRef.current = null;
      setSelectedUserId(null);
      if (ready && followRef.current) {
        startCameraTransition(reduceMotion ? 0 : FOCUS_ANIMATION_MS, focusModeRef.current, null);
      }
    }
  }, [passengers, selectedUserId, ready, reduceMotion]);

  // When a route to a passenger becomes active (or switches target) while compass mode is on,
  // snap the camera view back onto the route-aligned navigation pose.
  useEffect(() => {
    if (!ready || !drivingRoute || !alignToRouteRef.current) return;
    const anchor = shownRef.current ?? effectiveSnappedPosition ?? driverPosition;
    if (!anchor) return;
    followRef.current = true;
    setFollowing(true);
    startCameraTransition(reduceMotion ? 0 : FOCUS_ANIMATION_MS);
  }, [drivingRoute, routeTargetUserId, ready, reduceMotion]);

  useEffect(() => {
    if (ready && followRef.current && !alignToRouteRef.current) {
      startCameraTransition(reduceMotion ? 0 : 500);
    }
  }, [passengers, reduceMotion, ready]);

  const onMapLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height: h } = e.nativeEvent.layout;
    setMapSize((prev) => (prev.width === width && prev.height === h ? prev : { width, height: h }));
  }, []);

  const onRegionWillChange = useCallback(({ nativeEvent }: { nativeEvent: { userInteraction: boolean } }) => {
    if (!nativeEvent.userInteraction) return;
    cancelCameraTransition();
    followRef.current = false;
    setFollowing(false);
  }, []);
  const onStyleLoaded = useCallback(() => setReady(true), []);
  const onDidFinishLoadingMap = useCallback(() => {
    if (
      routeSnappedPositionRef.current === null &&
      streetSnapRef.current === null &&
      driverPositionRef.current !== null
    ) {
      void runStreetSnapRef.current(driverPositionRef.current);
    }
  }, []);

  function applyFocus(mode: FocusMode, nextSelectedUserId: string | null) {
    selectedUserIdRef.current = nextSelectedUserId;
    setSelectedUserId(nextSelectedUserId);
    focusModeRef.current = mode;
    setFocusMode(mode);
    followRef.current = true;
    setFollowing(true);
    startCameraTransition(reduceMotion ? 0 : FOCUS_ANIMATION_MS, mode, nextSelectedUserId);
  }

  const selectPassengerRef = useRef((userId: string) => applyFocus('selected', userId));
  selectPassengerRef.current = (userId: string) => applyFocus('selected', userId);

  const onPassengerPress = useCallback(
    (event: { nativeEvent: { features?: ReadonlyArray<{ properties?: Record<string, unknown> | null }> } }) => {
      const userId = event.nativeEvent.features?.[0]?.properties?.userId;
      if (typeof userId === 'string') selectPassengerRef.current(userId);
    },
    [],
  );

  function selectNearest() {
    applyFocus('selected', null);
  }

  function focusSelected() {
    applyFocus('selected', selectedUserIdRef.current);
  }

  function focusAll() {
    if (alignToRouteRef.current) {
      alignToRouteRef.current = false;
      setAlignToRoute(false);
    }
    applyFocus('all', selectedUserIdRef.current);
  }

  function toggleRouteAlignment() {
    const next = !alignToRouteRef.current;
    alignToRouteRef.current = next;
    setAlignToRoute(next);
    followRef.current = true;
    setFollowing(true);
    const duration = reduceMotion ? 0 : FOCUS_ANIMATION_MS;
    if (!startCameraTransition(duration, focusModeRef.current, selectedUserIdRef.current)) {
      const anchor = shownRef.current ?? displayDriverPosition ?? driverPosition;
      if (anchor) {
        const nextBearing = next ? resolveDriverHeadingFor(anchor, true) : 0;
        cameraRef.current?.easeTo({
          center: [anchor.lng, anchor.lat],
          bearing: nextBearing,
          duration,
          easing: 'ease',
        });
      }
    }
  }

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
  const nearestId = nearest?.passenger.userId ?? null;
  const selectedId = selectedPassenger?.userId ?? null;
  const selectedLabel = selectedPassenger ? labels[selectedPassenger.userId] ?? selectedPassenger.name : null;
  const isShowingAll = focusMode === 'all' && following;
  const toggleAction =
    passengers.length > 1
      ? isShowingAll
        ? nearest !== null
          ? { label: 'Más cercano', onPress: selectNearest }
          : null
        : { label: 'Ver todos', onPress: focusAll }
      : null;
  const activeRoute = useMemo(
    () => (drivingRoute ? trimRouteToDriver(drivingRoute, displayDriverPosition) : null),
    [drivingRoute, displayDriverPosition],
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

  const targetPassengerHeadings = useMemo<Record<string, number | null>>(() => {
    const map: Record<string, number | null> = {};
    for (const p of passengers) {
      map[p.userId] = typeof p.heading === 'number' && Number.isFinite(p.heading) ? p.heading : null;
    }
    return map;
  }, [passengers]);
  const smoothPassengerHeadings = useSmoothedHeadingMap(targetPassengerHeadings, 500, reduceMotion);

  const passengersGeoJson = useMemo<GeoJSON.FeatureCollection<GeoJSON.Point>>(() => {
    const rank = (userId: string) => (userId === selectedId ? 2 : userId === nearestId ? 1 : 0);
    const ordered = [...passengers].sort((a, b) => rank(a.userId) - rank(b.userId));
    return {
      type: 'FeatureCollection',
      features: ordered.map((p) => {
        const isSelected = p.userId === selectedId;
        const isNearest = p.userId === nearestId;
        const label = labels[p.userId] ?? p.name;
        const dist = driverPosition ? formatDistance(distanceMeters(driverPosition, p)) : null;
        const showDistance = (isSelected || isNearest) && dist !== null;
        const displayText = showDistance ? `${label} · ${dist}` : label;
        const smoothHeading = smoothPassengerHeadings[p.userId] ?? null;
        const hasHeading = smoothHeading !== null;
        return {
          type: 'Feature',
          id: p.userId,
          geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
          properties: {
            userId: p.userId,
            displayText,
            tier: isSelected ? 'selected' : isNearest ? 'nearest' : 'other',
            sortKey: rank(p.userId),
            scale: isSelected ? 1.12 : 1.0,
            hasHeading,
            heading: hasHeading ? smoothHeading : 0,
          },
        };
      }),
    };
  }, [passengers, labels, driverPosition, selectedId, nearestId, smoothPassengerHeadings]);

  const routeRoadHeading = useMemo(
    () => routeBearingAtPosition(drivingRoute, driverPosition),
    [drivingRoute, driverPosition],
  );
  const shownRoadHeading = useMemo(
    () => routeBearingAtPosition(drivingRoute, shown ?? displayDriverPosition),
    [drivingRoute, shown, displayDriverPosition],
  );
  const onRoutePoseChangeRef = useRef(onRoutePoseChange);
  onRoutePoseChangeRef.current = onRoutePoseChange;

  const relayedHeading = useMemo(() => {
    if (routeRoadHeading !== null) return routeRoadHeading;
    if (drivingHeadingRef.current.isMoving(Date.now())) {
      return (
        (streetSnap && drivingHeadingRef.current.travelHeading() !== null ? streetSnap.roadBearing : null) ??
        drivingHeadingRef.current.travelHeading()
      );
    }
    return null;
  }, [routeRoadHeading, streetSnap, driverPosition]);

  useEffect(() => {
    const nextLat = effectiveSnappedPosition?.lat ?? null;
    const nextLng = effectiveSnappedPosition?.lng ?? null;
    const prev = lastEmittedPoseRef.current;
    if (prev.lat === nextLat && prev.lng === nextLng && prev.heading === relayedHeading) {
      return;
    }
    lastEmittedPoseRef.current = { lat: nextLat, lng: nextLng, heading: relayedHeading };
    onRoutePoseChangeRef.current?.({
      position: effectiveSnappedPosition,
      heading: relayedHeading,
    });
  }, [effectiveSnappedPosition, relayedHeading]);

  useEffect(() => () => {
    onRoutePoseChangeRef.current?.({ position: null, heading: null });
  }, []);

  const streetHeading =
    streetSnap && drivingHeadingRef.current.travelHeading() !== null ? streetSnap.roadBearing : null;
  const resolvedHeading = drivingHeadingRef.current.resolve({
    routeRoadHeading: shownRoadHeading,
    streetRoadHeading: streetHeading,
    alignToRoute,
    rawCompass: driverHeading,
    movementHeading,
    nowMs: Date.now(),
  });
  const rawDriverHeading = resolvedHeading.heading;
  const effectiveDriverHeading = useSmoothedAngle(rawDriverHeading, 220, reduceMotion) ?? rawDriverHeading;
  effectiveDriverHeadingRef.current = effectiveDriverHeading;
  useEffect(() => {
    if (!ready || !alignToRouteRef.current || !followRef.current) return;
    if (Date.now() < animatingUntilRef.current) return;
    const anchor = predictGlidePosition(glideRef.current, Date.now() + 150, shownRef.current ?? driverPosition);
    if (!anchor) return;
    cameraRef.current?.easeTo({
      center: [anchor.lng, anchor.lat],
      zoom: NAV_ZOOM,
      padding: navPaddingRef.current,
      bearing: effectiveDriverHeading,
      duration: 150,
      easing: 'linear',
    });
  }, [effectiveDriverHeading, ready]);
  const driverGeoJson = useMemo(
    () => singlePointGeoJson(shown, { heading: effectiveDriverHeading }),
    [shown, effectiveDriverHeading],
  );

  const hasMapControls = true;
  const compassFacingHeading = resolvedHeading.calibratedCompass ?? effectiveDriverHeading;
  const compassMapBearing = alignToRoute ? effectiveDriverHeading : 0;

  return (
    <MapFrame near={false} height={height} fullBleed={fullBleed}>
      <Map
        ref={mapRef}
        style={styles.fill}
        onLayout={onMapLayout}
        mapStyle={RHEO_MAP_STYLE_JSON}
        logo={false}
        compass={false}
        attribution={false}
        dragPan
        touchRotate
        touchPitch={false}
        onRegionWillChange={onRegionWillChange}
        onDidFinishLoadingStyle={onStyleLoaded}
        onDidFinishLoadingMap={onDidFinishLoadingMap}
      >
        <Images images={MAP_IMAGES} />
        <Camera ref={cameraRef} initialViewState={INITIAL_VIEW_STATE} />
        {ready && (
          <GeoJSONSource id="driving-route" data={routeGeoJson}>
            {ROUTE_LAYERS}
          </GeoJSONSource>
        )}
        {ready && (
          <GeoJSONSource
            id="passengers-source"
            data={passengersGeoJson}
            onPress={onPassengerPress}
            hitbox={PASSENGERS_HITBOX}
          >
            {PASSENGER_LAYERS}
          </GeoJSONSource>
        )}
        {ready && (
          <GeoJSONSource id="driver-source" data={driverGeoJson}>
            {DRIVER_ICON_LAYER}
          </GeoJSONSource>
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
              {toggleAction && (
                <Pressable
                  onPress={toggleAction.onPress}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.recenter, pressed && styles.btnPressed]}
                >
                  <Text style={styles.recenterText}>{toggleAction.label}</Text>
                </Pressable>
              )}
              <View style={styles.nearestRow} pointerEvents="box-none">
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
                <View style={styles.compassSlot}>
                  <CompassButton
                    facingHeading={compassFacingHeading}
                    mapBearing={compassMapBearing}
                    alignedToRoute={alignToRoute}
                    onPress={toggleRouteAlignment}
                  />
                </View>
              </View>
            </View>
          ) : (
            <View style={styles.nearestRow} pointerEvents="box-none">
              {hasAnyPosition && !following && (
                <Pressable
                  onPress={focusAll}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.recenter, pressed && styles.btnPressed]}
                >
                  <Text style={styles.recenterText}>Centrar mapa</Text>
                </Pressable>
              )}
              <View style={styles.compassSlot}>
                <CompassButton
                  facingHeading={compassFacingHeading}
                  mapBearing={compassMapBearing}
                  alignedToRoute={alignToRoute}
                  onPress={toggleRouteAlignment}
                />
              </View>
            </View>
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
  bottomAction: {
    width: '100%',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 6,
  },
  nearestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
  },
  compassSlot: {
    marginLeft: 'auto',
    flexShrink: 0,
  },
  nearestBtn: {
    backgroundColor: colors.accent,
    borderWidth: 2,
    borderColor: colors.dark,
    borderRadius: 999,
    minHeight: 46,
    flexShrink: 1,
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
