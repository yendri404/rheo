import { nextRoute, type CompanyRepository } from '../companies/company.ts';
import { AppError } from '../shared/app-error.ts';
import { isMember, type Role, type User, type UserRepository } from '../users/user.ts';
import type { TripEvents, TripNotifier, TripRepository, TripState } from './ports.ts';
import { localClock, resolveOpenRoute } from './schedule.ts';
import type { ActiveTrip, RouteSignup, TripRecord, TripReport } from './trip.ts';

const DEFAULT_ACTIVE_TRIPS_CACHE_TTL_MS = 5_000;

type Dependencies = {
  trips: TripRepository;
  users: UserRepository;
  companies: CompanyRepository;
  events: TripEvents;
  notifier: TripNotifier;
  timeZone?: string;
  now?: () => Date;
  onBackgroundError?: (error: unknown) => void;
  /** Short safety TTL for the in-memory active trips cache (invalidated immediately on mutations). */
  activeTripsCacheTtlMs?: number;
};

/** Every company has its own trip and its own route rotation; users only reach the companies they belong to. */
export class TripService {
  readonly #trips: TripRepository;
  readonly #users: UserRepository;
  readonly #companies: CompanyRepository;
  readonly #events: TripEvents;
  readonly #notifier: TripNotifier;
  readonly #timeZone: string;
  readonly #now: () => Date;
  readonly #onBackgroundError: (error: unknown) => void;
  readonly #activeTripsCacheTtlMs: number;
  #activeTripsCache: { trips: ActiveTrip[]; expiresAtMs: number } | null = null;
  #activeTripsInFlight: Promise<ActiveTrip[]> | null = null;
  #activeTripsVersion = 0;

  constructor(deps: Dependencies) {
    this.#trips = deps.trips;
    this.#users = deps.users;
    this.#companies = deps.companies;
    this.#events = deps.events;
    this.#notifier = deps.notifier;
    this.#timeZone = deps.timeZone ?? 'America/Caracas';
    this.#now = deps.now ?? (() => new Date());
    this.#onBackgroundError = deps.onBackgroundError ?? (() => {});
    this.#activeTripsCacheTtlMs = deps.activeTripsCacheTtlMs ?? DEFAULT_ACTIVE_TRIPS_CACHE_TTL_MS;
  }

  /** Does not check membership: callers resolve the company for the user first. */
  async state(companyId: string): Promise<TripState> {
    const clock = localClock(this.#now(), this.#timeZone);
    const [activeTrip, lastRouteId, company, latestStartTimes, signups] = await Promise.all([
      this.#trips.findActive(companyId),
      this.#trips.lastRouteId(companyId),
      this.#companies.findById(companyId),
      this.#trips.latestRouteStartTimesOnDate(companyId, clock.dateKey, this.#timeZone),
      this.#trips.listRouteSignups(companyId, clock.dateKey),
    ]);
    const routes = company?.routes ?? [];
    const signupsByRoute: Record<string, RouteSignup[]> = {};
    for (const signup of signups) {
      (signupsByRoute[signup.routeId] ??= []).push(signup);
    }
    const open = activeTrip === null ? resolveOpenRoute(routes, clock, latestStartTimes) : null;
    const openRoute = open ? { route: open, passengers: signupsByRoute[open.id] ?? [] } : null;
    return { companyId, activeTrip, nextRoute: nextRoute(routes, lastRouteId), openRoute, routes, signupsByRoute };
  }

  /** Broadcasts the current snapshot of a company without sending push notifications. */
  publishState(companyId: string): Promise<TripState> {
    return this.#publish(companyId);
  }

  /**
   * Every running trip, across companies.
   * Served from a short-lived in-memory cache with in-flight deduplication and immediate
   * invalidation on trip mutations, so high-frequency GPS relays do not hit PostgreSQL per fix.
   */
  activeTrips(): Promise<ActiveTrip[]> {
    const nowMs = this.#now().getTime();
    if (this.#activeTripsCache && nowMs < this.#activeTripsCache.expiresAtMs) {
      return Promise.resolve(this.#activeTripsCache.trips);
    }
    if (this.#activeTripsInFlight) return this.#activeTripsInFlight;

    const version = this.#activeTripsVersion;
    const pending = this.#trips.listActive().then(
      (trips) => {
        if (this.#activeTripsVersion === version && this.#activeTripsCacheTtlMs > 0) {
          this.#activeTripsCache = {
            trips,
            expiresAtMs: this.#now().getTime() + this.#activeTripsCacheTtlMs,
          };
        }
        return trips;
      },
    ).finally(() => {
      if (this.#activeTripsInFlight === pending) this.#activeTripsInFlight = null;
    });

    this.#activeTripsInFlight = pending;
    return pending;
  }

  /** Drops the cached active trips snapshot (e.g. after admin edits to a user). */
  invalidateActiveTrips(): void {
    this.#activeTripsVersion += 1;
    this.#activeTripsCache = null;
    this.#activeTripsInFlight = null;
  }

  /** Recent trips (active or finished) with company names resolved, newest first. */
  async history(companyId?: string): Promise<TripReport[]> {
    const [records, companies] = await Promise.all([
      this.#trips.listHistory({ companyId }),
      this.#companies.list(),
    ]);
    const names = new Map(companies.map((c) => [c.id, c.name]));
    return records.map((record) => toReport(record, names.get(record.companyId) ?? ''));
  }

  /** Single trip report (for admin). Throws TRIP_NOT_FOUND if missing. */
  async reportById(tripId: string): Promise<TripReport> {
    const record = await this.#trips.findRecord(tripId);
    if (!record) throw new AppError('TRIP_NOT_FOUND', 'Trip not found.');
    const company = await this.#companies.findById(record.companyId);
    return toReport(record, company?.name ?? '');
  }

  /** Single trip report for a driver belonging to the trip's company. */
  async reportForDriver(actor: User, tripId: string): Promise<TripReport> {
    const record = await this.#trips.findRecord(tripId);
    if (!record) throw new AppError('TRIP_NOT_FOUND', 'Trip not found.');
    requireAccess(actor, 'driver', record.companyId);
    const company = await this.#companies.findById(record.companyId);
    return toReport(record, company?.name ?? '');
  }

  async start(actor: User, companyId: string, routeId?: string): Promise<TripState> {
    requireAccess(actor, 'driver', companyId);
    const tripState = await this.state(companyId);
    let route = tripState.openRoute?.route ?? tripState.nextRoute;
    if (!route) throw new AppError('NO_ROUTES', 'This company has no routes yet.');
    // If the driver picked a specific route, use it (must belong to this company).
    if (routeId !== undefined) {
      const picked = tripState.routes.find((r) => r.id === routeId);
      if (!picked) throw new AppError('ROUTE_NOT_FOUND', 'The selected route does not belong to this company.');
      route = picked;
    }
    const now = this.#now();
    const { dateKey } = localClock(now, this.#timeZone);
    await this.#trips.start({ companyId, route, driverId: actor.id, at: now, serviceDate: dateKey });
    this.invalidateActiveTrips();
    // Notifications must never block or fail the start itself.
    this.#notifyPassengers(companyId, route.name).catch(this.#onBackgroundError);
    return this.#publish(companyId);
  }

  async join(actor: User, companyId: string): Promise<TripState> {
    requireAccess(actor, 'passenger', companyId);
    const now = this.#now();
    const active = await this.#trips.findActive(companyId);
    if (active) {
      const result = await this.#trips.addPassenger(active.id, actor.id, now);
      if (result === 'trip_not_active') throw noActiveTrip();
      this.invalidateActiveTrips();
      return this.#publish(companyId);
    }
    const tripState = await this.state(companyId);
    if (tripState.activeTrip) {
      const result = await this.#trips.addPassenger(tripState.activeTrip.id, actor.id, now);
      if (result === 'trip_not_active') throw noActiveTrip();
      this.invalidateActiveTrips();
      return this.#publish(companyId);
    }
    if (!tripState.openRoute) throw noActiveTrip();
    const { dateKey } = localClock(now, this.#timeZone);
    const result = await this.#trips.addRouteSignup(companyId, tripState.openRoute.route.id, dateKey, actor.id, now);
    if (result === 'trip_active') {
      const started = await this.#requireActive(companyId);
      const joined = await this.#trips.addPassenger(started.id, actor.id, now);
      if (joined === 'trip_not_active') throw noActiveTrip();
      this.invalidateActiveTrips();
    }
    return this.#publish(companyId);
  }

  /** Passenger cancels their seat. Idempotent; refused once the driver picked them up. */
  async leave(actor: User, companyId: string): Promise<TripState> {
    requireAccess(actor, 'passenger', companyId);
    const active = await this.#trips.findActive(companyId);
    if (active) return this.#leaveActive(active.id, actor.id, companyId);
    const tripState = await this.state(companyId);
    if (tripState.activeTrip) return this.#leaveActive(tripState.activeTrip.id, actor.id, companyId);
    if (!tripState.openRoute) throw noActiveTrip();
    const { dateKey } = localClock(this.#now(), this.#timeZone);
    const result = await this.#trips.removeRouteSignup(companyId, tripState.openRoute.route.id, dateKey, actor.id);
    if (result === 'trip_active') {
      const started = await this.#requireActive(companyId);
      return this.#leaveActive(started.id, actor.id, companyId);
    }
    return result === 'removed' ? this.#publish(companyId) : this.state(companyId);
  }

  async #leaveActive(tripId: string, userId: string, companyId: string): Promise<TripState> {
    const result = await this.#trips.removePassenger(tripId, userId);
    if (result === 'trip_not_active') throw noActiveTrip();
    if (result === 'already_confirmed') {
      throw new AppError('STOP_ALREADY_CONFIRMED', 'The driver already confirmed this stop.');
    }
    if (result === 'removed') {
      this.invalidateActiveTrips();
      return this.#publish(companyId);
    }
    return this.state(companyId);
  }

  async confirmStop(actor: User, companyId: string, passengerId: string): Promise<TripState> {
    requireAccess(actor, 'driver', companyId);
    const trip = await this.#requireActive(companyId);
    const result = await this.#trips.confirmStop(trip.id, passengerId, this.#now());
    if (result === 'not_in_trip') {
      throw new AppError('PASSENGER_NOT_IN_TRIP', 'The passenger is not part of the active trip.');
    }
    this.invalidateActiveTrips();
    return this.#publish(companyId);
  }

  async finish(actor: User, companyId: string): Promise<TripState> {
    requireAccess(actor, 'driver', companyId);
    const trip = await this.#requireActive(companyId);
    const result = await this.#trips.finish(trip.id, this.#now());
    if (result === 'trip_not_active') throw noActiveTrip();
    if (result === 'pending_stops') {
      throw new AppError('PENDING_STOPS', 'Every passenger stop must be confirmed before finishing the trip.');
    }
    this.invalidateActiveTrips();
    return this.#publish(companyId);
  }

  async #requireActive(companyId: string): Promise<ActiveTrip> {
    const trip = await this.#trips.findActive(companyId);
    if (!trip) throw noActiveTrip();
    return trip;
  }

  async #publish(companyId: string): Promise<TripState> {
    const state = await this.state(companyId);
    this.#events.publish(state);
    return state;
  }

  async #notifyPassengers(companyId: string, routeName: string): Promise<void> {
    const tokens = await this.#users.pushTokensFor('passenger', companyId);
    if (tokens.length > 0) await this.#notifier.tripStarted(routeName, tokens);
  }
}

function requireAccess(actor: User, role: Role, companyId: string): void {
  if (actor.role !== role) throw new AppError('FORBIDDEN', `Only a ${role} can do this.`);
  if (!isMember(actor, companyId)) throw new AppError('FORBIDDEN', 'You are not registered in this company.');
}

function noActiveTrip(): AppError {
  return new AppError('NO_ACTIVE_TRIP', 'There is no active trip.');
}

function toReport(record: TripRecord, companyName: string): TripReport {
  return {
    id: record.id,
    companyId: record.companyId,
    companyName,
    driverName: record.driverName,
    route: record.route,
    status: record.status,
    startedAt: record.startedAt.toISOString(),
    finishedAt: record.finishedAt ? record.finishedAt.toISOString() : null,
    passengers: record.passengers.map((passenger, index) => ({
      order: index + 1,
      userId: passenger.userId,
      name: passenger.name,
      address: passenger.address,
      joinedAt: passenger.joinedAt.toISOString(),
      confirmedAt: passenger.confirmedAt ? passenger.confirmedAt.toISOString() : null,
    })),
  };
}
