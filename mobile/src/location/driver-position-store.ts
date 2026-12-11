import { useEffect, useState } from 'react';
import type { LatLng } from '../map/proximity';

export type LocalDriverPosition = LatLng & {
  heading: number | null;
  accuracy?: number | null;
  speed?: number | null;
};

type Listener = (position: LocalDriverPosition | null) => void;

let current: LocalDriverPosition | null = null;
let lastFixAt: number | null = null;
let wsConnected = false;
const listeners = new Set<Listener>();

/** Publishes the driver's latest local GPS fix (or null when tracking stops). */
export function publishLocalDriverPosition(position: LocalDriverPosition | null): void {
  current = position;
  lastFixAt = position ? Date.now() : null;
  for (const listener of listeners) listener(position);
}

/** Timestamp (epoch ms) of the last fresh local GPS fix, or null when no fix is active. */
export function getLastLocalDriverFixAt(): number | null {
  return lastFixAt;
}

/** Refreshes the last-fix timestamp when a stationary GPS probe confirms the device is still alive. */
export function touchLocalDriverFixAt(at: number | null = Date.now()): void {
  lastFixAt = at;
}

/** Tracks whether the driver's `/ws/location` socket is authenticated and open (WS-primary transport on web). */
export function setDriverWsConnected(connected: boolean): void {
  wsConnected = connected;
}

export function isDriverWsConnected(): boolean {
  return wsConnected;
}

/** Subscribes to the driver's own live GPS position without starting a second GPS watch. */
export function useLocalDriverPosition(): LocalDriverPosition | null {
  const [position, setPosition] = useState<LocalDriverPosition | null>(current);

  useEffect(() => {
    setPosition(current);
    listeners.add(setPosition);
    return () => {
      listeners.delete(setPosition);
    };
  }, []);

  return position;
}
