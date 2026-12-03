import type { Route } from '../companies/company.ts';
import type { ActiveTrip, RouteSignup, TripRecord } from './trip.ts';

export type OpenRouteState = { route: Route; passengers: RouteSignup[] };

/** The trip state of one company. */
export type TripState = {
  companyId: string;
  activeTrip: ActiveTrip | null;
  /** Route the next started trip will use; null while the company has no routes. */
  nextRoute: Route | null;
  /** Route currently open for pre-start passenger opt-in; null while a trip is running or none is open. */
  openRoute: OpenRouteState | null;
  /** All routes of the company, in rotation order. Empty when the company has no routes. */
  routes: Route[];
  /** Today's pre-start passenger signups grouped by route id. */
  signupsByRoute: Record<string, RouteSignup[]>;
};

export type NewTrip = { companyId: string; route: Route; driverId: string; at: Date; serviceDate?: string };

/**
 * Persistence port. Conditional writes are atomic in the adapter so concurrent requests cannot
 * break the invariants (one active trip per company, finish only when all stops are confirmed).
 */
export interface TripRepository {
  findActive(companyId: string): Promise<ActiveTrip | null>;
  /** Every running trip, across companies. */
  listActive(): Promise<ActiveTrip[]>;
  /** Route of the company's latest trip; null when it never ran one or that route was deleted. */
  lastRouteId(companyId: string): Promise<string | null>;
  /** Latest local start time (`HH:MM`) per route id for trips started on `serviceDate` (in `timeZone`). */
  latestRouteStartTimesOnDate(companyId: string, serviceDate: string, timeZone: string): Promise<Map<string, string>>;
  /** Pre-start passenger signups for a company on `serviceDate`, ordered by join time. */
  listRouteSignups(companyId: string, serviceDate: string): Promise<RouteSignup[]>;
  /** Idempotent pre-start opt-in. Returns `trip_active` if a trip is already running in the company. */
  addRouteSignup(
    companyId: string,
    routeId: string,
    serviceDate: string,
    userId: string,
    at: Date,
  ): Promise<'added' | 'trip_active'>;
  /** Removes a pre-start opt-in. Returns `trip_active` if a trip is already running in the company. */
  removeRouteSignup(
    companyId: string,
    routeId: string,
    serviceDate: string,
    userId: string,
  ): Promise<'removed' | 'not_signed_up' | 'trip_active'>;
  /** Throws AppError TRIP_ALREADY_ACTIVE when the company already has a running trip. */
  start(trip: NewTrip): Promise<void>;
  /** Idempotent: joining twice keeps the original join. */
  addPassenger(tripId: string, userId: string, at: Date): Promise<'added' | 'trip_not_active'>;
  /** A passenger whose stop was already confirmed (picked up) cannot be removed. */
  removePassenger(tripId: string, userId: string): Promise<'removed' | 'not_in_trip' | 'already_confirmed' | 'trip_not_active'>;
  /** Idempotent: confirming twice keeps the original confirmation time. */
  confirmStop(tripId: string, userId: string, at: Date): Promise<'confirmed' | 'not_in_trip'>;
  finish(tripId: string, at: Date): Promise<'finished' | 'pending_stops' | 'trip_not_active'>;
  /** Recent trips (newest first), optionally scoped to one company. */
  listHistory(options?: { companyId?: string; limit?: number }): Promise<TripRecord[]>;
  /** Single trip record (active or finished) with passengers in stop order, or null if not found. */
  findRecord(tripId: string): Promise<TripRecord | null>;
}

/** Realtime fan-out of a company's current state to its connected members. */
export interface TripEvents {
  publish(state: TripState): void;
}

/** Push notifications for users who are not looking at the app. */
export interface TripNotifier {
  tripStarted(routeName: string, pushTokens: string[]): Promise<void>;
}
