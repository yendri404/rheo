import { Map as MapLibreMap, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { bearingDegrees } from '../location/heading';
import { createDrivingHeadingTracker } from '../location/driving-heading';
import { useSmoothedAngle, useSmoothedHeadingMap } from '../location/use-smoothed-heading';
import { CompassButton } from '../ui/compass-button';
import { colors, fonts } from '../ui/theme';
import {
  createCameraTransition,
  stepCameraTransition,
  type CameraPose,
  type LinearGlide,
} from './camera-transition';
import { formatDuration, routeBearingAtPosition, routeToGeoJson, snapPositionToRoute, trimRouteToDriver } from './driving-route';
import {
  CLOSE_UP_ZOOM,
  fitBoundsCamera,
  framingFor,
  framingForMany,
  NAV_ZOOM,
  navigationPadding,
  safeViewportPadding,
  type FitPadding,
} from './framing';
import { registerWebMarkerImages } from './load-marker-images.web';
import { MapFrame } from './map-frame';
import {
  DRIVER_ICON_SIZE_EXPRESSION,
  EMPTY_FEATURE_COLLECTION,
  MARKER_IMAGE_IDS,
  PASSENGER_ICON_SIZE_EXPRESSION,
  PASSENGER_TEXT_SIZE_EXPRESSION,
  singlePointGeoJson,
} from './map-markers';
import { buildPassengerLabels } from './passenger-label';
import type { PassengerMarker, PassengersMapProps } from './passengers-map';
import { distanceMeters, formatDistance, nearestPassenger, type LatLng } from './proximity';
import {
  createRoadCandidateCache,
  DRIVABLE_ROAD_LAYER_IDS,
  extractRoadCandidates,
  OPENMAPTILES_ROAD_SOURCE_LAYER,
  OPENMAPTILES_SOURCE_ID,
  sameLatLng,
  searchRadiusPixels,
  snapToNearestRoad,
  type GeoJsonFeatureLike,
  type StreetSnapResult,
} from './road-snap';
import { useDrivingRoute } from './use-driving-route';

const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_MAP_HEIGHT = 420;
const GLIDE_MS = 1_000;
const FOCUS_ANIMATION_MS = 650;

type FocusMode = 'all' | 'selected';

if (typeof window !== 'undefined') setWorkerUrl(new URL('/maplibre-gl-worker.mjs', window.location.origin).href);

const ROUTE_SOURCE_ID = 'driving-route';
const ROUTE_CASING_LAYER_ID = 'driving-route-casing';
const ROUTE_LINE_LAYER_ID = 'driving-route-line';
const PASSENGERS_SOURCE_ID = 'passengers-source';
const PASSENGER_ICON_LAYER_ID = 'passenger-icons';
const PASSENGER_LABEL_LAYER_ID = 'passenger-labels';
const DRIVER_SOURCE_ID = 'driver-source';
const DRIVER_LAYER_ID = 'driver-icon';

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
  bearing = 0,
  alignToRoute = false,
  navPadding: FitPadding = padding,
) {
  if (alignToRoute && driver) {
    return {
      center: { lng: driver.lng, lat: driver.lat },
      zoom: NAV_ZOOM,
      bearing,
      padding: navPadding,
    };
  }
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
    return { center: { lng: framing.center[0], lat: framing.center[1] }, zoom: framing.zoom, bearing, padding };
  }
  const canvas = map.getCanvas();
  const width = canvas.clientWidth || 390;
  const height = canvas.clientHeight || 700;
  const fitted = fitBoundsCamera({
    bounds: framing.bounds,
    width,
    height,
    padding,
    maxZoom: CLOSE_UP_ZOOM,
  });
  return { ...fitted, bearing, padding };
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function PassengersMap({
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
  const containerRef = useRef<ComponentRef<typeof View>>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const passengersRef = useRef<PassengerMarker[]>(passengers);
  passengersRef.current = passengers;
  const shownRef = useRef<LatLng | null>(null);
  const driverHeadingRef = useRef<number | null>(driverHeading);
  driverHeadingRef.current = driverHeading;
  const movementHeadingRef = useRef<number>(0);
  const [targetDriverHeading, setTargetDriverHeading] = useState<number>(driverHeading ?? 0);
  const smoothDriverHeading = useSmoothedAngle(targetDriverHeading, 220, prefersReducedMotion()) ?? targetDriverHeading;
  const effectiveDriverHeadingRef = useRef<number>(smoothDriverHeading);
  effectiveDriverHeadingRef.current = smoothDriverHeading;
  const driverGeoJsonRef = useRef<GeoJSON.FeatureCollection<GeoJSON.Point>>(EMPTY_FEATURE_COLLECTION);
  const frameRef = useRef<number | null>(null);
  const glideRef = useRef<LinearGlide | null>(null);
  const lastGlideTickRef = useRef<number>(-1);
  const transitionFrameRef = useRef<number | null>(null);
  const cameraTransitionActiveRef = useRef(false);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const focusModeRef = useRef<FocusMode>('all');
  const [focusMode, setFocusMode] = useState<FocusMode>('all');
  const selectedUserIdRef = useRef<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const alignToRouteRef = useRef(false);
  const [alignToRoute, setAlignToRoute] = useState(false);
  const drivableLayersRef = useRef<string[]>([]);
  const roadCacheRef = useRef(createRoadCandidateCache());
  const [mapStyleReady, setMapStyleReady] = useState(false);
  const mapStyleReadyRef = useRef(false);
  const [streetSnap, setStreetSnap] = useState<StreetSnapResult | null>(null);
  const streetSnapRef = useRef<StreetSnapResult | null>(null);
  const driverPositionRef = useRef(driverPosition);
  driverPositionRef.current = driverPosition;
  const routeSnappedPositionRef = useRef<LatLng | null>(null);
  const drivingHeadingRef = useRef(createDrivingHeadingTracker());
  const lastEmittedPoseRef = useRef<{ lat: number | null; lng: number | null; heading: number | null }>({
    lat: null,
    lng: null,
    heading: null,
  });
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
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
  const selectedId = selectedPassenger?.userId ?? null;
  const nearestId = nearest?.passenger.userId ?? null;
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
  const routeRoadHeading = useMemo(
    () => routeBearingAtPosition(drivingRoute, driverPosition),
    [drivingRoute, driverPosition],
  );

  function computeStreetSnap(pos: (LatLng & { accuracy?: number | null }) | null): StreetSnapResult | null {
    const map = mapRef.current;
    if (!map || !pos || !mapStyleReadyRef.current) return null;
    try {
      const canvas = map.getCanvas();
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const pt = map.project([pos.lng, pos.lat]);
      const radiusPx = searchRadiusPixels(pos.lat, map.getZoom());

      let features: GeoJsonFeatureLike[] = [];
      if (
        drivableLayersRef.current.length > 0 &&
        w > 0 &&
        h > 0 &&
        pt.x >= -radiusPx &&
        pt.x <= w + radiusPx &&
        pt.y >= -radiusPx &&
        pt.y <= h + radiusPx
      ) {
        features = map.queryRenderedFeatures(
          [
            [pt.x - radiusPx, pt.y - radiusPx],
            [pt.x + radiusPx, pt.y + radiusPx],
          ],
          { layers: drivableLayersRef.current },
        ) as unknown as GeoJsonFeatureLike[];
      }

      if (features.length === 0 && map.getSource(OPENMAPTILES_SOURCE_ID)) {
        features = map.querySourceFeatures(OPENMAPTILES_SOURCE_ID, {
          sourceLayer: OPENMAPTILES_ROAD_SOURCE_LAYER,
        }) as unknown as GeoJsonFeatureLike[];
      }

      const extracted = extractRoadCandidates(features);
      if (extracted.length > 0) {
        roadCacheRef.current.add(extracted, pos);
      }

      return snapToNearestRoad(roadCacheRef.current.values(), pos, {
        travelHeading: drivingHeadingRef.current.travelHeading(),
        accuracy: pos.accuracy ?? null,
        previous: streetSnapRef.current,
      });
    } catch {
      return null;
    }
  }
  const computeStreetSnapRef = useRef(computeStreetSnap);
  computeStreetSnapRef.current = computeStreetSnap;

  useEffect(() => {
    drivingHeadingRef.current.onPosition(driverPosition, Date.now());
  }, [driverPosition]);

  const isOnDrivingRoute = routeSnappedPosition !== null;
  useEffect(() => {
    if (!driverPosition || isOnDrivingRoute) {
      streetSnapRef.current = null;
      setStreetSnap((prev) => (prev === null ? prev : null));
      return;
    }
    if (!mapStyleReady) return;
    const next = computeStreetSnap(driverPosition);
    streetSnapRef.current = next;
    setStreetSnap((prev) => (sameLatLng(prev?.position ?? null, next?.position ?? null) ? prev : next));
  }, [driverPosition, isOnDrivingRoute, mapStyleReady]);

  const effectiveSnappedPosition = useMemo(
    () => routeSnappedPosition ?? streetSnap?.position ?? null,
    [routeSnappedPosition, streetSnap],
  );
  const displayDriverPosition = effectiveSnappedPosition ?? driverPosition;
  const displayDriverPositionRef = useRef(displayDriverPosition);
  displayDriverPositionRef.current = displayDriverPosition;
  const onRoutePoseChangeRef = useRef(onRoutePoseChange);
  onRoutePoseChangeRef.current = onRoutePoseChange;
  const onTargetPassengerChangeRef = useRef(onTargetPassengerChange);
  onTargetPassengerChangeRef.current = onTargetPassengerChange;

  useEffect(() => {
    onTargetPassengerChangeRef.current?.(selectedId);
  }, [selectedId]);

  useEffect(() => () => {
    onTargetPassengerChangeRef.current?.(null);
  }, []);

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

  const activeRoute = useMemo(
    () => (drivingRoute ? trimRouteToDriver(drivingRoute, displayDriverPosition) : null),
    [drivingRoute, displayDriverPosition],
  );
  const routeGeoJson = useMemo(() => routeToGeoJson(activeRoute), [activeRoute]);
  const routeGeoJsonRef = useRef(routeGeoJson);
  routeGeoJsonRef.current = routeGeoJson;

  const targetPassengerHeadings = useMemo<Record<string, number | null>>(() => {
    const map: Record<string, number | null> = {};
    for (const p of passengers) {
      map[p.userId] = typeof p.heading === 'number' && Number.isFinite(p.heading) ? p.heading : null;
    }
    return map;
  }, [passengers]);
  const smoothPassengerHeadings = useSmoothedHeadingMap(targetPassengerHeadings, 500, prefersReducedMotion());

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
  const passengersGeoJsonRef = useRef(passengersGeoJson);
  passengersGeoJsonRef.current = passengersGeoJson;

  function resolveDriverHeading(point: LatLng | null): number {
    const routeHeading = routeBearingAtPosition(drivingRouteRef.current, point);
    const streetHeading =
      streetSnapRef.current && drivingHeadingRef.current.travelHeading() !== null
        ? streetSnapRef.current.roadBearing
        : null;
    return drivingHeadingRef.current.resolve({
      routeRoadHeading: routeHeading,
      streetRoadHeading: streetHeading,
      alignToRoute: alignToRouteRef.current,
      rawCompass: driverHeadingRef.current,
      movementHeading: movementHeadingRef.current,
      nowMs: Date.now(),
    }).heading;
  }

  function syncDriverSource(map: MapLibreMap | null, point: LatLng | null, heading = effectiveDriverHeadingRef.current) {
    const fc = singlePointGeoJson(point, { heading });
    driverGeoJsonRef.current = fc;
    const source = map?.getSource(DRIVER_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(fc);
  }

  function advanceDriverGlide(now: number) {
    const glide = glideRef.current;
    if (!glide || lastGlideTickRef.current === now) return;
    lastGlideTickRef.current = now;
    const t = Math.min(1, Math.max(0, (now - glide.startedAt) / glide.durationMs));
    const point: LatLng = {
      lng: glide.from.lng + (glide.target.lng - glide.from.lng) * t,
      lat: glide.from.lat + (glide.target.lat - glide.from.lat) * t,
    };
    shownRef.current = point;
    const nextHeading = resolveDriverHeading(point);
    setTargetDriverHeading(nextHeading);
    syncDriverSource(mapRef.current, point, effectiveDriverHeadingRef.current);
    if (t >= 1) glideRef.current = null;
  }

  function cancelCameraTransition() {
    if (transitionFrameRef.current !== null) {
      cancelAnimationFrame(transitionFrameRef.current);
      transitionFrameRef.current = null;
    }
    cameraTransitionActiveRef.current = false;
  }

  function currentCameraBearing(point: LatLng | null): number {
    return alignToRouteRef.current ? resolveDriverHeading(point) : 0;
  }

  function liveCameraTarget(map: MapLibreMap, mode = focusModeRef.current, activeSelectedUserId = selectedUserIdRef.current): CameraPose | null {
    const anchor = shownRef.current ?? displayDriverPositionRef.current ?? driverPositionRef.current;
    const bearing = alignToRouteRef.current ? effectiveDriverHeadingRef.current : 0;
    return cameraFor(
      map,
      anchor,
      passengersRef.current,
      mode,
      activeSelectedUserId,
      paddingByModeRef.current[mode],
      bearing,
      alignToRouteRef.current,
      navPaddingRef.current,
    );
  }

  function startCameraTransition(
    map: MapLibreMap,
    getTarget: () => CameraPose | null,
    duration = FOCUS_ANIMATION_MS,
    initialBearingOverride?: number,
  ) {
    cancelCameraTransition();
    map.stop();
    const initialTarget = getTarget();
    if (!initialTarget) return;
    const ms = prefersReducedMotion() ? 0 : duration;
    if (ms <= 0) {
      map.jumpTo({
        ...initialTarget,
        bearing: initialBearingOverride ?? initialTarget.bearing,
      });
      return;
    }
    const currentCenter = map.getCenter();
    const currentPadding = map.getPadding();
    const startPose: CameraPose = {
      center: { lng: currentCenter.lng, lat: currentCenter.lat },
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      padding: {
        top: currentPadding.top ?? 0,
        bottom: currentPadding.bottom ?? 0,
        left: currentPadding.left ?? 0,
        right: currentPadding.right ?? 0,
      },
    };
    const startedAt = performance.now();
    const transition = createCameraTransition(startPose, initialTarget, startedAt, ms);
    cameraTransitionActiveRef.current = true;

    const tick = (now: number) => {
      if (!cameraTransitionActiveRef.current || mapRef.current !== map) {
        transitionFrameRef.current = null;
        return;
      }
      // Advance the driver marker first so the camera targets the exact same sub-frame position.
      advanceDriverGlide(now);
      const liveTarget = getTarget();
      if (!liveTarget) {
        cancelCameraTransition();
        return;
      }
      const { pose, done } = stepCameraTransition(transition, liveTarget, now);
      map.jumpTo(pose);
      if (done) {
        transitionFrameRef.current = null;
        cameraTransitionActiveRef.current = false;
      } else {
        transitionFrameRef.current = requestAnimationFrame(tick);
      }
    };
    transitionFrameRef.current = requestAnimationFrame(tick);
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
    startCameraTransition(map, () => liveCameraTarget(map, mode, nextSelectedUserId), FOCUS_ANIMATION_MS);
  }

  function toggleRouteAlignment() {
    const next = !alignToRouteRef.current;
    alignToRouteRef.current = next;
    setAlignToRoute(next);
    followRef.current = true;
    setFollowing(true);
    const map = mapRef.current;
    if (!map) return;
    const anchor = shownRef.current ?? displayDriverPosition ?? driverPosition;
    const nextHeading = resolveDriverHeading(anchor);
    setTargetDriverHeading(nextHeading);
    const nextBearing = next ? nextHeading : 0;
    const getTarget = () => liveCameraTarget(map);
    if (getTarget()) {
      if (prefersReducedMotion()) {
        effectiveDriverHeadingRef.current = nextHeading;
      }
      startCameraTransition(map, getTarget, FOCUS_ANIMATION_MS, nextBearing);
    } else {
      cancelCameraTransition();
      const ms = prefersReducedMotion() ? 0 : FOCUS_ANIMATION_MS;
      if (ms <= 0) map.setBearing(nextBearing);
      else map.easeTo({ bearing: nextBearing, duration: ms });
    }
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
    if (alignToRouteRef.current) {
      alignToRouteRef.current = false;
      setAlignToRoute(false);
    }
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
      attributionControl: false,
    });
    map.touchPitch.disable();
    map.on('style.load', () => {
      const styleLayers = map.getStyle().layers ?? [];
      const layerIds = new Set(styleLayers.map((l) => l.id));
      drivableLayersRef.current = DRIVABLE_ROAD_LAYER_IDS.filter((id) => layerIds.has(id));
      mapStyleReadyRef.current = true;
      setMapStyleReady(true);
      for (const layer of styleLayers) {
        if (layer.type === 'fill-extrusion') map.setLayoutProperty(layer.id, 'visibility', 'none');
      }
      registerWebMarkerImages(map);

      if (!map.getSource(ROUTE_SOURCE_ID)) {
        map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: routeGeoJsonRef.current });
        map.addLayer({
          id: ROUTE_CASING_LAYER_ID,
          type: 'line',
          source: ROUTE_SOURCE_ID,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': colors.primary, 'line-width': 8, 'line-opacity': 0.5 },
        });
        map.addLayer({
          id: ROUTE_LINE_LAYER_ID,
          type: 'line',
          source: ROUTE_SOURCE_ID,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': colors.primaryLight, 'line-width': 5.5, 'line-opacity': 0.85 },
        });
      }

      if (!map.getSource(PASSENGERS_SOURCE_ID)) {
        map.addSource(PASSENGERS_SOURCE_ID, { type: 'geojson', data: passengersGeoJsonRef.current });
        map.addLayer({
          id: PASSENGER_ICON_LAYER_ID,
          type: 'symbol',
          source: PASSENGERS_SOURCE_ID,
          layout: {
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
          },
        });
        map.addLayer({
          id: PASSENGER_LABEL_LAYER_ID,
          type: 'symbol',
          source: PASSENGERS_SOURCE_ID,
          layout: {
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
            'icon-text-fit-padding': [4, 10, 4, 10],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'text-field': ['get', 'displayText'],
            'text-font': ['Noto Sans Bold'],
            'text-size': PASSENGER_TEXT_SIZE_EXPRESSION as unknown as number,
            'text-anchor': 'bottom',
            'text-offset': [0, -1.75],
            'text-allow-overlap': true,
            'text-ignore-placement': true,
            'symbol-sort-key': ['get', 'sortKey'],
          },
          paint: {
            'text-color': ['match', ['get', 'tier'], 'selected', colors.dark, colors.white],
          },
        });

        const handlePassengerClick = (event: { features?: Array<{ properties?: Record<string, unknown> }> }) => {
          const userId = event.features?.[0]?.properties?.userId;
          if (typeof userId === 'string') selectPassengerRef.current(userId);
        };
        const setPointer = () => {
          map.getCanvas().style.cursor = 'pointer';
        };
        const clearPointer = () => {
          map.getCanvas().style.cursor = '';
        };
        for (const layerId of [PASSENGER_ICON_LAYER_ID, PASSENGER_LABEL_LAYER_ID]) {
          map.on('click', layerId, handlePassengerClick);
          map.on('mouseenter', layerId, setPointer);
          map.on('mouseleave', layerId, clearPointer);
        }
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
            'icon-rotate': ['get', 'heading'],
            'icon-rotation-alignment': 'map',
            'icon-pitch-alignment': 'map',
            'icon-anchor': 'center',
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          },
        });
      }
    });
    map.on('dragstart', () => {
      cancelCameraTransition();
      followRef.current = false;
      setFollowing(false);
    });
    map.on('rotatestart', (event) => {
      if (!event.originalEvent) return;
      cancelCameraTransition();
      followRef.current = false;
      setFollowing(false);
      if (alignToRouteRef.current) {
        alignToRouteRef.current = false;
        setAlignToRoute(false);
      }
    });
    map.on('zoomstart', (event) => {
      if (!event.originalEvent) return;
      cancelCameraTransition();
      followRef.current = false;
      setFollowing(false);
    });
    map.on('idle', () => {
      if (
        routeSnappedPositionRef.current === null &&
        streetSnapRef.current === null &&
        driverPositionRef.current !== null
      ) {
        const next = computeStreetSnapRef.current(driverPositionRef.current);
        if (next) {
          streetSnapRef.current = next;
          setStreetSnap((prev) => (sameLatLng(prev?.position ?? null, next.position) ? prev : next));
        }
      }
    });
    mapRef.current = map;
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      cancelCameraTransition();
      glideRef.current = null;
      map.remove();
      mapRef.current = null;
      shownRef.current = null;
      mapStyleReadyRef.current = false;
      setMapStyleReady(false);
      drivableLayersRef.current = [];
      roadCacheRef.current.clear();
      drivingHeadingRef.current.reset();
    };
  }, []);

  // Glide the driver marker between GPS fixes (snapped to the active route when on-road).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !displayDriverPosition) return;
    const target: LatLng = { lng: displayDriverPosition.lng, lat: displayDriverPosition.lat };
    const from = shownRef.current;
    if (from) {
      const movedBearing = bearingDegrees(from, target);
      if (movedBearing !== null) movementHeadingRef.current = movedBearing;
    }

    if (!from) {
      shownRef.current = target;
      const initialHeading = resolveDriverHeading(target);
      effectiveDriverHeadingRef.current = initialHeading;
      setTargetDriverHeading(initialHeading);
      syncDriverSource(map, target, initialHeading);
      const cam = cameraFor(
        map,
        target,
        passengersRef.current,
        focusModeRef.current,
        selectedUserIdRef.current,
        paddingByModeRef.current[focusModeRef.current],
        currentCameraBearing(target),
        alignToRouteRef.current,
        navPaddingRef.current,
      );
      if (cam) map.jumpTo(cam);
      return;
    }

    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    if (prefersReducedMotion()) {
      glideRef.current = null;
      shownRef.current = target;
      const nextHeading = resolveDriverHeading(target);
      effectiveDriverHeadingRef.current = nextHeading;
      setTargetDriverHeading(nextHeading);
      syncDriverSource(map, target, nextHeading);
      if (followRef.current && !cameraTransitionActiveRef.current) {
        const cam = cameraFor(
          map,
          target,
          passengersRef.current,
          focusModeRef.current,
          selectedUserIdRef.current,
          paddingByModeRef.current[focusModeRef.current],
          currentCameraBearing(target),
          alignToRouteRef.current,
          navPaddingRef.current,
        );
        if (cam) map.jumpTo(cam);
      }
      return;
    }
    const startedAt = performance.now();
    glideRef.current = { from, target, startedAt, durationMs: GLIDE_MS };
    lastGlideTickRef.current = -1;
    const step = (time: number) => {
      advanceDriverGlide(time);
      const point = shownRef.current;
      if (followRef.current && !cameraTransitionActiveRef.current && point) {
        const cam = cameraFor(
          map,
          point,
          passengersRef.current,
          focusModeRef.current,
          selectedUserIdRef.current,
          paddingByModeRef.current[focusModeRef.current],
          alignToRouteRef.current ? effectiveDriverHeadingRef.current : 0,
          alignToRouteRef.current,
          navPaddingRef.current,
        );
        if (cam) map.jumpTo(cam);
      }
      frameRef.current = glideRef.current !== null ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);
  }, [displayDriverPosition]);

  // Update target driver rotation when compass/GPS heading, route, street snap, or route-alignment mode changes.
  useEffect(() => {
    const point = shownRef.current ?? displayDriverPosition;
    if (!point) return;
    setTargetDriverHeading(resolveDriverHeading(point));
  }, [driverHeading, drivingRoute, streetSnap, alignToRoute]);

  // Apply smoothed driver rotation immediately to the GPU symbol layer, and lock camera bearing
  // to rotation changes whenever route-alignment is active (even if the user pans/zooms).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !shownRef.current) return;
    syncDriverSource(map, shownRef.current, smoothDriverHeading);
    if (alignToRouteRef.current && !cameraTransitionActiveRef.current) {
      map.setBearing(smoothDriverHeading);
    }
  }, [smoothDriverHeading]);

  // Once the selected passenger is picked up, clear the manual selection so the route
  // automatically recalculates to the next closest passenger and smoothly re-frames.
  useEffect(() => {
    if (selectedUserId !== null && !passengers.some((p) => p.userId === selectedUserId)) {
      selectedUserIdRef.current = null;
      setSelectedUserId(null);
      const map = mapRef.current;
      if (map && followRef.current) {
        startCameraTransition(map, () => liveCameraTarget(map, focusModeRef.current, null), FOCUS_ANIMATION_MS);
      }
    }
  }, [passengers, selectedUserId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource(PASSENGERS_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(passengersGeoJson);
  }, [passengersGeoJson]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource(ROUTE_SOURCE_ID) as GeoJSONSource | undefined;
    source?.setData(routeGeoJson);
  }, [routeGeoJson]);

  // When a route to a passenger becomes active (or switches target) while compass mode is on,
  // snap the camera view back onto the route-aligned navigation pose.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !drivingRoute || !alignToRouteRef.current) return;
    const anchor = shownRef.current ?? effectiveSnappedPosition ?? driverPosition;
    if (!anchor) return;
    followRef.current = true;
    setFollowing(true);
    const nextHeading = resolveDriverHeading(anchor);
    setTargetDriverHeading(nextHeading);
    startCameraTransition(map, () => liveCameraTarget(map), FOCUS_ANIMATION_MS, nextHeading);
  }, [drivingRoute, routeTargetUserId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followRef.current || alignToRouteRef.current) return;
    startCameraTransition(map, () => liveCameraTarget(map), 500);
  }, [passengers]);

  const hasAnyPosition = driverPosition !== null || passengers.length > 0;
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
  const isShowingAll = focusMode === 'all' && following;
  const toggleAction =
    passengers.length > 1
      ? isShowingAll
        ? nearest !== null
          ? { label: 'Más cercano', onPress: selectNearest }
          : null
        : { label: 'Ver todos', onPress: focusAll }
      : null;
  const hasMapControls = true;
  const compassFacingHeading = drivingHeadingRef.current.calibratedCompass(driverHeading) ?? smoothDriverHeading;
  const compassMapBearing = alignToRoute ? smoothDriverHeading : 0;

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
    borderRadius: 10,
    boxShadow: '0px 4px 12px rgba(0, 0, 0, 0.25)',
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
