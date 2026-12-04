import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { wsUrl } from '../api/api-url';
import type { LatLng } from '../map/proximity';

export type PassengerLocationMap = Record<string, LatLng>;

const MAX_BACKOFF_MS = 15_000;
/** Brief delay after sending `auth` so the server finishes authenticating before receiving a position frame. */
const AUTH_SETTLE_MS = 350;

/**
 * Live positions of waiting passengers on the driver's active trip from /ws/location, and also
 * relays the driver's own position over the same authenticated socket so web PWAs never depend
 * solely on background HTTP reporting.
 */
export function usePassengerLocations(
  token: string,
  tripId: string | null,
  enabled: boolean,
  driverPosition: LatLng | null = null,
  onRemoteDriverPosition?: (position: LatLng | null) => void,
): PassengerLocationMap {
  const [locations, setLocations] = useState<PassengerLocationMap>({});
  const socketRef = useRef<WebSocket | null>(null);
  const readyRef = useRef(false);
  const driverPositionRef = useRef<LatLng | null>(driverPosition);
  driverPositionRef.current = driverPosition;
  const onRemoteDriverPositionRef = useRef(onRemoteDriverPosition);
  onRemoteDriverPositionRef.current = onRemoteDriverPosition;

  useEffect(() => {
    if (!enabled || !tripId) {
      setLocations({});
      onRemoteDriverPositionRef.current?.(null);
      socketRef.current = null;
      readyRef.current = false;
      return;
    }
    setLocations({});
    onRemoteDriverPositionRef.current?.(null);
    let socket: WebSocket | null = null;
    let disposed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let authTimer: ReturnType<typeof setTimeout> | undefined;

    function sendDriverPosition(target: WebSocket, pos: LatLng | null) {
      if (!pos || target.readyState !== WebSocket.OPEN) return;
      target.send(JSON.stringify({ type: 'position', lat: pos.lat, lng: pos.lng }));
    }

    function connect() {
      const current = new WebSocket(wsUrl('/ws/location'));
      socket = current;
      socketRef.current = current;
      readyRef.current = false;
      current.onopen = () => {
        current.send(JSON.stringify({ type: 'auth', token }));
        clearTimeout(authTimer);
        authTimer = setTimeout(() => {
          if (disposed || socketRef.current !== current) return;
          readyRef.current = true;
          sendDriverPosition(current, driverPositionRef.current);
        }, AUTH_SETTLE_MS);
      };
      current.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.type === 'driver-position') {
          attempt = 0;
          const { lat, lng } = message;
          if (typeof lat === 'number' && typeof lng === 'number') {
            onRemoteDriverPositionRef.current?.({ lat, lng });
          }
          return;
        }
        if (message.type !== 'passenger-position' || message.tripId !== tripId) return;
        attempt = 0;
        const { userId, lat, lng } = message;
        if (typeof userId !== 'string' || typeof lat !== 'number' || typeof lng !== 'number') return;
        setLocations((prev) => ({ ...prev, [userId]: { lat, lng } }));
      };
      current.onclose = (event) => {
        if (disposed || socket !== current || event.code === 4401) return;
        readyRef.current = false;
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
      previous?.close();
      connect();
    }

    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') reconnect();
    });

    return () => {
      disposed = true;
      clearTimeout(retry);
      clearTimeout(authTimer);
      subscription.remove();
      socketRef.current = null;
      readyRef.current = false;
      socket?.close();
    };
  }, [token, tripId, enabled]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || !driverPosition || !socket || !readyRef.current || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'position', lat: driverPosition.lat, lng: driverPosition.lng }));
  }, [enabled, driverPosition]);

  return locations;
}
