import { useEffect, useState } from 'react';
import type { LatLng } from '../map/proximity';

type Listener = (position: LatLng | null) => void;

let current: LatLng | null = null;
const listeners = new Set<Listener>();

/** Publishes the driver's latest local GPS fix (or null when tracking stops). */
export function publishLocalDriverPosition(position: LatLng | null): void {
  current = position;
  for (const listener of listeners) listener(position);
}

/** Subscribes to the driver's own live GPS position without starting a second GPS watch. */
export function useLocalDriverPosition(): LatLng | null {
  const [position, setPosition] = useState<LatLng | null>(current);

  useEffect(() => {
    setPosition(current);
    listeners.add(setPosition);
    return () => {
      listeners.delete(setPosition);
    };
  }, []);

  return position;
}
