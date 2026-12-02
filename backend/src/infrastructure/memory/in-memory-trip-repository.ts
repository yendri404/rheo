import { randomUUID } from 'node:crypto';
import type { RouteKind } from '../../companies/company.ts';
import { AppError } from '../../shared/app-error.ts';
import type { NewTrip, TripRepository } from '../../trips/ports.ts';
import { localClock } from '../../trips/schedule.ts';
import { sortPassengersInOrder, type ActiveTrip, type RouteSignup, type TripRecord } from '../../trips/trip.ts';
import { isMember, type UserRepository } from '../../users/user.ts';

type StoredPassenger = { userId: string; joinedAt: Date; confirmedAt: Date | null };
type StoredSignup = { companyId: string; routeId: string; serviceDate: string; userId: string; joinedAt: Date };
type StoredTrip = {
  id: string;
  companyId: string;
  driverId: string;
  routeId: string;
  route: { name: string; kind: RouteKind };
  startedAt: Date;
  finishedAt: Date | null;
  passengers: StoredPassenger[];
};

/** Test and local-dev adapter. Single-threaded JS keeps every method atomic. */
export class InMemoryTripRepository implements TripRepository {
  readonly #trips: StoredTrip[] = [];
  readonly #signups: StoredSignup[] = [];
  readonly #users: UserRepository;

  constructor(users: UserRepository) {
    this.#users = users;
  }

  async findActive(companyId: string): Promise<ActiveTrip | null> {
    const trip = this.#trips.find((candidate) => candidate.companyId === companyId && candidate.finishedAt === null);
    return trip ? this.#toActive(trip) : null;
  }

  async listActive(): Promise<ActiveTrip[]> {
    return Promise.all(this.#trips.filter((trip) => trip.finishedAt === null).map((trip) => this.#toActive(trip)));
  }

  async lastRouteId(companyId: string): Promise<string | null> {
    return this.#trips.findLast((trip) => trip.companyId === companyId)?.routeId ?? null;
  }

  async latestRouteStartTimesOnDate(
    companyId: string,
    serviceDate: string,
    timeZone: string,
  ): Promise<Map<string, string>> {
    const latest = new Map<string, string>();
    for (const trip of this.#trips) {
      if (trip.companyId !== companyId) continue;
      const clock = localClock(trip.startedAt, timeZone);
      if (clock.dateKey !== serviceDate) continue;
      const prev = latest.get(trip.routeId);
      if (prev === undefined || clock.timeKey > prev) {
        latest.set(trip.routeId, clock.timeKey);
      }
    }
    return latest;
  }

  async listRouteSignups(companyId: string, serviceDate: string): Promise<RouteSignup[]> {
    const matching = this.#signups.filter((s) => s.companyId === companyId && s.serviceDate === serviceDate);
    const resolved = await Promise.all(
      matching.map(async (s) => {
        const user = await this.#users.findById(s.userId);
        if (!user || !isMember(user, companyId)) return null;
        return {
          routeId: s.routeId,
          userId: s.userId,
          name: user.name,
          address: user.address,
          joinedAt: s.joinedAt,
        };
      }),
    );
    return resolved
      .filter((entry): entry is RouteSignup => entry !== null)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.name.localeCompare(b.name));
  }

  async addRouteSignup(
    companyId: string,
    routeId: string,
    serviceDate: string,
    userId: string,
    at: Date,
  ): Promise<'added' | 'trip_active'> {
    if (this.#trips.some((trip) => trip.companyId === companyId && trip.finishedAt === null)) {
      return 'trip_active';
    }
    if (
      !this.#signups.some(
        (s) => s.companyId === companyId && s.routeId === routeId && s.serviceDate === serviceDate && s.userId === userId,
      )
    ) {
      this.#signups.push({ companyId, routeId, serviceDate, userId, joinedAt: at });
    }
    return 'added';
  }

  async removeRouteSignup(
    companyId: string,
    routeId: string,
    serviceDate: string,
    userId: string,
  ): Promise<'removed' | 'not_signed_up' | 'trip_active'> {
    if (this.#trips.some((trip) => trip.companyId === companyId && trip.finishedAt === null)) {
      return 'trip_active';
    }
    const index = this.#signups.findIndex(
      (s) => s.companyId === companyId && s.routeId === routeId && s.serviceDate === serviceDate && s.userId === userId,
    );
    if (index === -1) return 'not_signed_up';
    this.#signups.splice(index, 1);
    return 'removed';
  }

  async start({ companyId, route, driverId, at, serviceDate }: NewTrip): Promise<void> {
    if (this.#trips.some((trip) => trip.companyId === companyId && trip.finishedAt === null)) {
      throw new AppError('TRIP_ALREADY_ACTIVE', 'A trip is already active.');
    }
    const passengers: StoredPassenger[] = [];
    if (serviceDate) {
      const due: { userId: string; joinedAt: Date; name: string }[] = [];
      for (let i = this.#signups.length - 1; i >= 0; i--) {
        const signup = this.#signups[i]!;
        if (signup.companyId === companyId && signup.routeId === route.id && signup.serviceDate === serviceDate) {
          this.#signups.splice(i, 1);
          const user = await this.#users.findById(signup.userId);
          if (user && isMember(user, companyId)) {
            due.push({ userId: signup.userId, joinedAt: signup.joinedAt, name: user.name });
          }
        }
      }
      due.sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.name.localeCompare(b.name));
      for (const entry of due) {
        passengers.push({ userId: entry.userId, joinedAt: entry.joinedAt, confirmedAt: null });
      }
    }
    this.#trips.push({
      id: randomUUID(),
      companyId,
      driverId,
      routeId: route.id,
      route: { name: route.name, kind: route.kind },
      startedAt: at,
      finishedAt: null,
      passengers,
    });
  }

  async addPassenger(tripId: string, userId: string, at: Date): Promise<'added' | 'trip_not_active'> {
    const trip = this.#activeById(tripId);
    if (!trip) return 'trip_not_active';
    if (!trip.passengers.some((passenger) => passenger.userId === userId)) {
      trip.passengers.push({ userId, joinedAt: at, confirmedAt: null });
    }
    return 'added';
  }

  async removePassenger(
    tripId: string,
    userId: string,
  ): Promise<'removed' | 'not_in_trip' | 'already_confirmed' | 'trip_not_active'> {
    const trip = this.#activeById(tripId);
    if (!trip) return 'trip_not_active';
    const index = trip.passengers.findIndex((passenger) => passenger.userId === userId);
    if (index === -1) return 'not_in_trip';
    if (trip.passengers[index]!.confirmedAt !== null) return 'already_confirmed';
    trip.passengers.splice(index, 1);
    return 'removed';
  }

  async confirmStop(tripId: string, userId: string, at: Date): Promise<'confirmed' | 'not_in_trip'> {
    const passenger = this.#activeById(tripId)?.passengers.find((candidate) => candidate.userId === userId);
    if (!passenger) return 'not_in_trip';
    passenger.confirmedAt ??= at;
    return 'confirmed';
  }

  async finish(tripId: string, at: Date): Promise<'finished' | 'pending_stops' | 'trip_not_active'> {
    const trip = this.#activeById(tripId);
    if (!trip) return 'trip_not_active';
    if (trip.passengers.some((passenger) => passenger.confirmedAt === null)) return 'pending_stops';
    trip.finishedAt = at;
    return 'finished';
  }

  async listHistory(options?: { companyId?: string; limit?: number }): Promise<TripRecord[]> {
    const limit = options?.limit ?? 100;
    const filtered = options?.companyId
      ? this.#trips.filter((trip) => trip.companyId === options.companyId)
      : this.#trips;
    // Newest first, matching Postgres `ORDER BY t.seq DESC`.
    const recent = [...filtered].reverse().slice(0, limit);
    return Promise.all(recent.map((trip) => this.#toRecord(trip)));
  }

  async findRecord(tripId: string): Promise<TripRecord | null> {
    const trip = this.#trips.find((candidate) => candidate.id === tripId);
    return trip ? this.#toRecord(trip) : null;
  }

  #activeById(tripId: string): StoredTrip | undefined {
    return this.#trips.find((trip) => trip.id === tripId && trip.finishedAt === null);
  }

  async #toActive(trip: StoredTrip): Promise<ActiveTrip> {
    const passengers = await this.#resolvePassengers(trip);
    return {
      id: trip.id,
      companyId: trip.companyId,
      driverId: trip.driverId,
      route: { ...trip.route },
      startedAt: trip.startedAt,
      passengers,
    };
  }

  async #toRecord(trip: StoredTrip): Promise<TripRecord> {
    const [passengers, driver] = await Promise.all([
      this.#resolvePassengers(trip),
      this.#users.findById(trip.driverId),
    ]);
    return {
      id: trip.id,
      companyId: trip.companyId,
      driverId: trip.driverId,
      driverName: driver?.name ?? null,
      route: { ...trip.route },
      status: trip.finishedAt === null ? 'active' : 'finished',
      startedAt: trip.startedAt,
      finishedAt: trip.finishedAt,
      passengers: sortPassengersInOrder(passengers),
    };
  }

  #resolvePassengers(trip: StoredTrip) {
    return Promise.all(
      trip.passengers.map(async (passenger) => {
        const user = await this.#users.findById(passenger.userId);
        return { ...passenger, name: user?.name ?? '', address: user?.address ?? '' };
      }),
    );
  }
}
