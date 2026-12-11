import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { wsUrl } from '../api/api-url';
import { shouldEmitHeading } from '../location/heading';
import type { LatLng } from '../map/proximity';
import { isStale, measuredAt, SILENT_SOCKET_MS } from './driver-position';
import type { ServerEtaUpdate } from './pickup-eta';

/** `measuredAt`: when the position was true, on this phone's clock (see driver-position.ts). */
export type DriverPosition = { lat: number; lng: number; heading: number | null; at: string; measuredAt: number };

const MAX_BACKOFF_MS = 15_000;
/** Brief delay after sending `auth` so the server finishes authenticating before receiving `passenger-position`. */
const AUTH_SETTLE_MS = 350;
/** Minimum interval between heading-only WS updates (2 s for passengers to save resources). */
const HEADING_SEND_INTERVAL_MS = 2_000;
const HEADING_SEND_MIN_DELTA = 8;
/** Re-send stationary passenger position periodically so slow WS auth or driver reconnects never miss it. */
const PASSENGER_HEARTBEAT_MS = 12_000;

/**
 * Live driver position from /ws/location, and shares the passenger's own position + compass heading
 * back to the driver while `enabled` (waiting for pickup). The server enforces that only joined,
 * unconfirmed passengers can share and only the trip's driver receives it.
 */
export function useDriverLocation(
  token: string,
  enabled: boolean,
  ownPosition: LatLng | null = null,
  ownHeading: number | null = null,
) {
  const [position, setPosition] = useState<DriverPosition | null>(null);
  const [isNext, setIsNext] = useState(false);
  const [eta, setEta] = useState<ServerEtaUpdate | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const etaSeqRef = useRef(0);
  const socketRef = useRef<WebSocket | null>(null);
  const readyRef = useRef(false);
  const ownPositionRef = useRef<LatLng | null>(ownPosition);
  ownPositionRef.current = ownPosition;
  const ownHeadingRef = useRef<number | null>(ownHeading);
  ownHeadingRef.current = ownHeading;
  const lastSentHeadingRef = useRef<{ heading: number | null; at: number }>({ heading: null, at: 0 });
  const lastSentPositionAtRef = useRef<number>(0);
  const headingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!enabled) {
      setPosition(null);
      setIsNext(false);
      setEta(null);
      socketRef.current = null;
      readyRef.current = false;
      return;
    }
    let socket: WebSocket | null = null;
    let disposed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let authTimer: ReturnType<typeof setTimeout> | undefined;
    let lastActivity = Date.now();

    function sendOwnPosition(target: WebSocket, pos: LatLng | null, heading: number | null) {
      if (!pos || target.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      lastSentHeadingRef.current = { heading, at: now };
      lastSentPositionAtRef.current = now;
      target.send(JSON.stringify({ type: 'passenger-position', lat: pos.lat, lng: pos.lng, heading }));
    }

    function connect() {
      const current = new WebSocket(wsUrl('/ws/location'));
      socket = current;
      socketRef.current = current;
      readyRef.current = false;
      lastActivity = Date.now();
      current.onopen = () => {
        lastActivity = Date.now();
        current.send(JSON.stringify({ type: 'auth', token }));
        clearTimeout(authTimer);
        authTimer = setTimeout(() => {
          if (disposed || socketRef.current !== current) return;
          readyRef.current = true;
          sendOwnPosition(current, ownPositionRef.current, ownHeadingRef.current);
        }, AUTH_SETTLE_MS);
      };
      current.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.type === 'next-pickup') {
          attempt = 0;
          lastActivity = Date.now();
          const next = Boolean(message.isNext);
          setIsNext(next);
          if (!next) {
            setEta(null);
          } else if ('etaSeconds' in message) {
            const raw = message.etaSeconds;
            const etaSeconds =
              typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
            etaSeqRef.current += 1;
            setEta({
              etaSeconds,
              measuredAt: measuredAt(message.ageMs, Date.now()),
              seq: etaSeqRef.current,
            });
          }
          return;
        }
        if (message.type !== 'driver-position') return;
        attempt = 0;
        lastActivity = Date.now();
        setPosition({
          lat: message.lat,
          lng: message.lng,
          heading: message.heading ?? null,
          at: message.at,
          measuredAt: measuredAt(message.ageMs, Date.now()),
        });
      };
      current.onclose = (event) => {
        if (disposed || socket !== current || event.code === 4401) return;
        readyRef.current = false;
        retry = setTimeout(connect, Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt++));
      };
    }

    connect();

    /** Replaces the socket with a new one; the server answers a new connection with the last known position. */
    function reconnect() {
      lastActivity = Date.now();
      clearTimeout(retry);
      clearTimeout(authTimer);
      attempt = 0;
      const previous = socket;
      socket = null;
      readyRef.current = false;
      previous?.close();
      connect();
    }

    // A phone that changed network keeps a socket that looks open but receives nothing. The driver
    // reports every 10 s at most, so a long silence means this socket is dead.
    const watchdog = setInterval(() => {
      const now = Date.now();
      if (now - lastActivity >= SILENT_SOCKET_MS) {
        reconnect();
        return;
      }
      // Re-send a stationary passenger's position periodically so slow WS auth never drops the only fix.
      if (
        socket &&
        readyRef.current &&
        socket.readyState === WebSocket.OPEN &&
        ownPositionRef.current &&
        now - lastSentPositionAtRef.current >= PASSENGER_HEARTBEAT_MS
      ) {
        sendOwnPosition(socket, ownPositionRef.current, ownHeadingRef.current);
      }
    }, 6_000);

    // Back on screen (the PWA or app was in the background, where the OS freezes sockets): the
    // socket may look open and be dead, so do not wait for the watchdog to show where the driver is now.
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') reconnect();
    });

    return () => {
      disposed = true;
      clearTimeout(retry);
      clearTimeout(authTimer);
      clearInterval(watchdog);
      subscription.remove();
      socketRef.current = null;
      readyRef.current = false;
      socket?.close();
    };
  }, [token, enabled]);

  // Send the passenger's GPS updates to the driver as they arrive while waiting for pickup.
  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || !ownPosition || !socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) return;
    clearTimeout(headingTimerRef.current);
    headingTimerRef.current = undefined;
    const heading = ownHeadingRef.current;
    const now = Date.now();
    lastSentHeadingRef.current = { heading, at: now };
    lastSentPositionAtRef.current = now;
    socket.send(JSON.stringify({ type: 'passenger-position', lat: ownPosition.lat, lng: ownPosition.lng, heading }));
  }, [enabled, ownPosition]);

  // Relay compass turns at most every 2 s (with a trailing flush so the final heading is never dropped).
  useEffect(() => {
    if (!enabled || ownHeading === null) {
      clearTimeout(headingTimerRef.current);
      headingTimerRef.current = undefined;
      return;
    }
    const flush = () => {
      const socket = socketRef.current;
      const pos = ownPositionRef.current;
      const latestHeading = ownHeadingRef.current;
      if (!pos || latestHeading === null || !socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) {
        return;
      }
      if (!shouldEmitHeading(lastSentHeadingRef.current.heading, latestHeading, HEADING_SEND_MIN_DELTA)) return;
      lastSentHeadingRef.current = { heading: latestHeading, at: Date.now() };
      socket.send(JSON.stringify({ type: 'passenger-position', lat: pos.lat, lng: pos.lng, heading: latestHeading }));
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
  }, [enabled, ownHeading]);

  useEffect(() => () => clearTimeout(headingTimerRef.current), []);

  // Re-evaluate staleness even when no message arrives, and right away when the app returns to the
  // screen (timers are paused in the background, so `now` would be minutes old).
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') setNow(Date.now());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [enabled]);

  const requestEta = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'request-eta' }));
  }, []);

  const stale = position !== null && isStale(position.measuredAt, now);
  return { position, stale, isNext, eta, requestEta };
}
