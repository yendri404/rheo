import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { wsUrl } from '../api/api-url';
import {
  getLastLocalDriverFixAt,
  setDriverWsConnected,
  type LocalDriverPosition,
} from '../location/driver-position-store';
import { shouldEmitHeading } from '../location/heading';
import { canSendHeartbeat, HEARTBEAT_MS } from '../location/position-report';
import type { LatLng } from '../map/proximity';

export type PassengerLocation = LatLng & { heading: number | null };
export type PassengerLocationMap = Record<string, PassengerLocation>;

const MAX_BACKOFF_MS = 15_000;
/** Brief delay after sending `auth` so the server finishes authenticating before receiving a position frame. */
const AUTH_SETTLE_MS = 350;
/** Minimum interval between heading-only WS updates (~0.55 s for the driver, just above the server's 500 ms limit). */
const HEADING_SEND_INTERVAL_MS = 550;
const HEADING_SEND_MIN_DELTA = 5;

export type RemoteDriverPosition = LocalDriverPosition & { simulated?: boolean };

/**
 * Live positions of waiting passengers on the driver's active trip from /ws/location, and also
 * relays the driver's own position + compass heading over the same authenticated socket so web
 * PWAs never depend solely on background HTTP reporting.
 */
export function usePassengerLocations(
  token: string,
  tripId: string | null,
  enabled: boolean,
  driverPosition: LatLng | null = null,
  onRemoteDriverPosition?: (position: RemoteDriverPosition | null) => void,
  driverHeading: number | null = null,
  targetPassengerId: string | null = null,
): PassengerLocationMap {
  const [locations, setLocations] = useState<PassengerLocationMap>({});
  const socketRef = useRef<WebSocket | null>(null);
  const readyRef = useRef(false);
  const driverPositionRef = useRef<LatLng | null>(driverPosition);
  driverPositionRef.current = driverPosition;
  const driverHeadingRef = useRef<number | null>(driverHeading);
  driverHeadingRef.current = driverHeading;
  const targetPassengerIdRef = useRef<string | null>(targetPassengerId);
  targetPassengerIdRef.current = targetPassengerId;
  const lastSentHeadingRef = useRef<{ heading: number | null; at: number }>({ heading: null, at: 0 });
  const lastSentPositionAtRef = useRef<number>(0);
  const headingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onRemoteDriverPositionRef = useRef(onRemoteDriverPosition);
  onRemoteDriverPositionRef.current = onRemoteDriverPosition;

  useEffect(() => {
    if (!enabled || !tripId) {
      setLocations({});
      onRemoteDriverPositionRef.current?.(null);
      socketRef.current = null;
      readyRef.current = false;
      setDriverWsConnected(false);
      return;
    }
    setLocations({});
    onRemoteDriverPositionRef.current?.(null);
    let socket: WebSocket | null = null;
    let disposed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let authTimer: ReturnType<typeof setTimeout> | undefined;

    function sendDriverPosition(target: WebSocket, pos: LatLng | null, heading: number | null) {
      if (!pos || target.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      lastSentHeadingRef.current = { heading, at: now };
      lastSentPositionAtRef.current = now;
      target.send(
        JSON.stringify({
          type: 'position',
          lat: pos.lat,
          lng: pos.lng,
          heading,
          targetUserId: targetPassengerIdRef.current,
        }),
      );
    }

    function sendDriverTarget(target: WebSocket, userId: string | null) {
      if (target.readyState !== WebSocket.OPEN) return;
      target.send(JSON.stringify({ type: 'driver-target', userId }));
    }

    function connect() {
      const current = new WebSocket(wsUrl('/ws/location'));
      socket = current;
      socketRef.current = current;
      readyRef.current = false;
      setDriverWsConnected(false);
      current.onopen = () => {
        current.send(JSON.stringify({ type: 'auth', token }));
        clearTimeout(authTimer);
        authTimer = setTimeout(() => {
          if (disposed || socketRef.current !== current) return;
          readyRef.current = true;
          setDriverWsConnected(true);
          sendDriverPosition(current, driverPositionRef.current, driverHeadingRef.current);
          sendDriverTarget(current, targetPassengerIdRef.current);
        }, AUTH_SETTLE_MS);
      };
      current.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.type === 'driver-position') {
          attempt = 0;
          const { lat, lng, heading, accuracy, speed, simulated } = message;
          if (typeof lat === 'number' && typeof lng === 'number') {
            onRemoteDriverPositionRef.current?.({
              lat,
              lng,
              heading: typeof heading === 'number' && Number.isFinite(heading) ? heading : null,
              accuracy: typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
              speed: typeof speed === 'number' && Number.isFinite(speed) && speed >= 0 ? speed : null,
              simulated: simulated === true,
            });
          }
          return;
        }
        if (message.type !== 'passenger-position' || message.tripId !== tripId) return;
        attempt = 0;
        const { userId, lat, lng, heading } = message;
        if (typeof userId !== 'string' || typeof lat !== 'number' || typeof lng !== 'number') return;
        const validHeading = typeof heading === 'number' && Number.isFinite(heading) ? heading : null;
        setLocations((prev) => ({ ...prev, [userId]: { lat, lng, heading: validHeading } }));
      };
      current.onclose = (event) => {
        if (disposed || socket !== current || event.code === 4401) return;
        readyRef.current = false;
        setDriverWsConnected(false);
        retry = setTimeout(connect, Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt++));
      };
    }

    connect();

    function reconnect() {
      clearTimeout(retry);
      clearTimeout(authTimer);
      attempt = 0;
      const previous = socket;
      socket = null;
      readyRef.current = false;
      setDriverWsConnected(false);
      previous?.close();
      connect();
    }

    // Parked-driver WS heartbeat: keeps passengers from seeing "outdated" at long traffic lights
    // without colliding with HTTP fallback, and stops automatically once GPS goes silent.
    const heartbeat = setInterval(() => {
      const current = socketRef.current;
      const pos = driverPositionRef.current;
      if (!current || !readyRef.current || current.readyState !== WebSocket.OPEN || !pos) return;
      const now = Date.now();
      if (now - lastSentPositionAtRef.current < HEARTBEAT_MS) return;
      if (!canSendHeartbeat(getLastLocalDriverFixAt(), now)) return;
      sendDriverPosition(current, pos, driverHeadingRef.current);
    }, HEARTBEAT_MS / 2);

    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') reconnect();
    });

    return () => {
      disposed = true;
      clearTimeout(retry);
      clearTimeout(authTimer);
      clearInterval(heartbeat);
      subscription.remove();
      socketRef.current = null;
      readyRef.current = false;
      setDriverWsConnected(false);
      socket?.close();
    };
  }, [token, tripId, enabled]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || !driverPosition || !socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) return;
    clearTimeout(headingTimerRef.current);
    headingTimerRef.current = undefined;
    const heading = driverHeadingRef.current;
    const now = Date.now();
    lastSentHeadingRef.current = { heading, at: now };
    lastSentPositionAtRef.current = now;
    socket.send(
      JSON.stringify({
        type: 'position',
        lat: driverPosition.lat,
        lng: driverPosition.lng,
        heading,
        targetUserId: targetPassengerIdRef.current,
      }),
    );
  }, [enabled, driverPosition]);

  // Relay compass turns at most every 1 s (with a trailing flush so the final heading is never dropped).
  useEffect(() => {
    if (!enabled || driverHeading === null) {
      clearTimeout(headingTimerRef.current);
      headingTimerRef.current = undefined;
      return;
    }
    const flush = () => {
      const socket = socketRef.current;
      const pos = driverPositionRef.current;
      const latestHeading = driverHeadingRef.current;
      if (!pos || latestHeading === null || !socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      if (!shouldEmitHeading(lastSentHeadingRef.current.heading, latestHeading, HEADING_SEND_MIN_DELTA)) return;
      const now = Date.now();
      lastSentHeadingRef.current = { heading: latestHeading, at: now };
      lastSentPositionAtRef.current = now;
      socket.send(
        JSON.stringify({
          type: 'position',
          lat: pos.lat,
          lng: pos.lng,
          heading: latestHeading,
          targetUserId: targetPassengerIdRef.current,
        }),
      );
    };

    const elapsed = Date.now() - lastSentHeadingRef.current.at;
    if (elapsed >= HEADING_SEND_INTERVAL_MS) {
      clearTimeout(headingTimerRef.current);
      headingTimerRef.current = undefined;
      flush();
    } else if (!headingTimerRef.current) {
      headingTimerRef.current = setTimeout(() => {
        headingTimerRef.current = undefined;
        flush();
      }, HEADING_SEND_INTERVAL_MS - elapsed);
    }
  }, [enabled, driverHeading]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || !socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'driver-target', userId: targetPassengerId }));
  }, [enabled, targetPassengerId]);

  useEffect(() => () => clearTimeout(headingTimerRef.current), []);

  return locations;
}
