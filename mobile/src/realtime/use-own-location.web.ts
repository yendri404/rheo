import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { LatLng } from '../map/proximity';
import type { OwnLocation } from './use-own-location';

/** Web version: the browser's Geolocation API. The position never leaves the device. */
export function useOwnLocation(enabled: boolean): OwnLocation {
  const [position, setPosition] = useState<LatLng | null>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || !navigator.geolocation) {
      setPosition(null);
      return;
    }
    let watchId: number | null = null;
    let fellBack = false;
    const onPosition = ({ coords }: GeolocationPosition) => {
      setDenied(false);
      setPosition({ lat: coords.latitude, lng: coords.longitude });
    };
    const startWatch = (highAccuracy: boolean) => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = navigator.geolocation.watchPosition(
        onPosition,
        (error) => {
          if (error.code === error.PERMISSION_DENIED) {
            setDenied(true);
          } else if (highAccuracy && !fellBack) {
            fellBack = true;
            startWatch(false);
          }
        },
        { enableHighAccuracy: highAccuracy, maximumAge: 5_000, timeout: 15_000 },
      );
    };
    startWatch(true);
    // Browsers pause the watch in the background and may take a while to resume it. Ask for a
    // fresh fix as soon as the PWA is back on screen, instead of showing where the passenger was.
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') {
        navigator.geolocation.getCurrentPosition(
          onPosition,
          (error) => {
            if (error.code === error.PERMISSION_DENIED) setDenied(true);
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 },
        );
      }
    });
    return () => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      subscription.remove();
    };
  }, [enabled]);

  return { position, denied };
}
