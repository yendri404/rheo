import { useEffect, useState } from 'react';
import type { LatLng } from '../map/proximity';

export type LocalDriverPosition = LatLng & { heading: number | null };

type Listener = (position: LocalDriverPosition | null) => void;

let current: LocalDriverPosition | null = null;
const listeners = new Set<Listener>();

/** Publishes the driver's latest local GPS fix (or null when tracking stops). */
export function publishLocalDriverPosition(position: LocalDriverPosition | null): void {
  current = position;
  for (const listener of listeners) listener(position);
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
