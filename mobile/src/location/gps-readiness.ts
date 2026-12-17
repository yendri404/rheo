import type { RouteKind } from '../api/types';
import type { LocationIssue } from './web-geolocation.ts';

export type GpsReadinessInput = {
  position: { lat: number; lng: number } | null;
  denied: boolean;
  issue: LocationIssue;
  hint: string | null;
};

/** Only pickup routes need the passenger's live GPS so the driver can find them on the map. */
export function requiresGpsToJoin(routeKind: RouteKind | null | undefined): boolean {
  return routeKind === 'pickup';
}

/**
 * True when the passenger's GPS is active and delivering a valid position.
 * Blocks joining while permission is denied, location services are off, signal is unavailable,
 * or no GPS fix has been received yet.
 */
export function isGpsReadyForJoin(location: GpsReadinessInput): boolean {
  if (!location.position) return false;
  if (location.denied) return false;
  return location.issue === null || location.issue === 'approximate';
}

/** User-facing Spanish explanation shown when the passenger cannot join yet due to GPS. */
export function gpsJoinBlockMessage(location: GpsReadinessInput): string {
  if (location.hint) return location.hint;
  if (location.denied) {
    return 'Activa el GPS y permite el acceso a tu ubicación para poder agregarte a la lista del chofer.';
  }
  if (location.issue === 'signal-lost') {
    return 'No se detecta señal GPS. Activa la ubicación de tu teléfono e inténtalo de nuevo para unirte.';
  }
  return 'Verificando tu GPS… Espera a que se detecte tu ubicación para poder agregarte a la lista.';
}
