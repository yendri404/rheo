import type { RouteKind } from '../companies/company.ts';

export type TripPassenger = {
  userId: string;
  name: string;
  address: string;
  joinedAt: Date;
  confirmedAt: Date | null;
};

/** Passenger who confirmed attendance for a route before the driver started the trip. */
export type RouteSignup = {
  routeId: string;
  userId: string;
  name: string;
  address: string;
  joinedAt: Date;
};

/** A trip that is currently running. Finished trips only matter for route rotation. */
export type ActiveTrip = {
  id: string;
  companyId: string;
  /** Who started it; only this driver's position is shared. Null for trips started before drivers were tracked. */
  driverId: string | null;
  /** Snapshot taken at start, so editing or deleting the company route never changes a running trip. */
  route: { name: string; kind: RouteKind };
  startedAt: Date;
  passengers: TripPassenger[];
};

export function allStopsConfirmed(trip: ActiveTrip): boolean {
  return trip.passengers.every((passenger) => passenger.confirmedAt !== null);
}

/** A trip record (active or finished) with passengers ordered by pickup/stop confirmation time. */
export type TripRecord = {
  id: string;
  companyId: string;
  driverId: string | null;
  driverName: string | null;
  route: { name: string; kind: RouteKind };
  status: 'active' | 'finished';
  startedAt: Date;
  finishedAt: Date | null;
  passengers: TripPassenger[];
};

export type TripReportPassenger = {
  order: number;
  userId: string;
  name: string;
  address: string;
  joinedAt: string;
  confirmedAt: string | null;
};

export type TripReport = {
  id: string;
  companyId: string;
  companyName: string;
  driverName: string | null;
  route: { name: string; kind: RouteKind };
  status: 'active' | 'finished';
  startedAt: string;
  finishedAt: string | null;
  passengers: TripReportPassenger[];
};

/** Orders passengers by when their stop/pickup was confirmed, with unconfirmed ones at the end by join time. */
export function sortPassengersInOrder(passengers: TripPassenger[]): TripPassenger[] {
  return [...passengers].sort((a, b) => {
    if (a.confirmedAt && b.confirmedAt) {
      const diff = a.confirmedAt.getTime() - b.confirmedAt.getTime();
      if (diff !== 0) return diff;
    } else if (a.confirmedAt) {
      return -1;
    } else if (b.confirmedAt) {
      return 1;
    }
    const joinDiff = a.joinedAt.getTime() - b.joinedAt.getTime();
    if (joinDiff !== 0) return joinDiff;
    return a.name.localeCompare(b.name);
  });
}
