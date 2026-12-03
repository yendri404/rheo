import type { RouteKind } from '../companies/company.ts';
import type { User } from '../users/user.ts';
import type { TripState } from './ports.ts';
import { allStopsConfirmed } from './trip.ts';

export type RouteView = { name: string; kind: RouteKind; opensAt: string | null };
export type TripRouteView = { name: string; kind: RouteKind };
export type PreConfirmedPassengerView = { userId: string; name: string; address: string };
/** Route with its id, for the driver's route selection dropdown. */
export type RouteOptionView = {
  id: string;
  name: string;
  kind: RouteKind;
  opensAt: string | null;
  confirmedPassengers: PreConfirmedPassengerView[];
};

export type OpenRouteDriverView = {
  routeId: string;
  route: RouteView;
  passengers: PreConfirmedPassengerView[];
};

export type OpenRoutePassengerView = {
  routeId: string;
  route: RouteView;
  joined: boolean;
};

export type DriverTripView = {
  id: string;
  route: TripRouteView;
  startedAt: string;
  passengers: { userId: string; name: string; address: string; confirmed: boolean }[];
  canFinish: boolean;
};

/** Passengers never see other passengers' names or addresses. */
export type PassengerTripView = {
  id: string;
  route: TripRouteView;
  startedAt: string;
  joined: boolean;
  /** The driver confirmed this passenger's stop (picked up); cancelling is no longer allowed. */
  confirmed: boolean;
};

/** `nextRoute` is null while the company has no routes. */
export type StateView =
  | {
      role: 'driver';
      companyId: string;
      nextRoute: RouteView | null;
      openRoute: OpenRouteDriverView | null;
      routes: RouteOptionView[];
      activeTrip: DriverTripView | null;
    }
  | {
      role: 'passenger';
      companyId: string;
      nextRoute: RouteView | null;
      openRoute: OpenRoutePassengerView | null;
      activeTrip: PassengerTripView | null;
    };

export function viewFor(state: TripState, user: User): StateView {
  const trip = state.activeTrip;
  const nextRoute = state.nextRoute && { name: state.nextRoute.name, kind: state.nextRoute.kind, opensAt: state.nextRoute.opensAt };
  if (user.role === 'driver') {
    const toPreConfirmed = (list: { userId: string; name: string; address: string }[]): PreConfirmedPassengerView[] =>
      list.map(({ userId, name, address }) => ({ userId, name, address }));
    return {
      role: 'driver',
      companyId: state.companyId,
      nextRoute,
      openRoute: state.openRoute && {
        routeId: state.openRoute.route.id,
        route: {
          name: state.openRoute.route.name,
          kind: state.openRoute.route.kind,
          opensAt: state.openRoute.route.opensAt,
        },
        passengers: toPreConfirmed(state.openRoute.passengers),
      },
      routes: state.routes.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        opensAt: r.opensAt,
        confirmedPassengers: toPreConfirmed(state.signupsByRoute[r.id] ?? []),
      })),
      activeTrip: trip && {
        id: trip.id,
        route: trip.route,
        startedAt: trip.startedAt.toISOString(),
        passengers: trip.passengers.map(({ userId, name, address, confirmedAt }) => ({
          userId,
          name,
          address,
          confirmed: confirmedAt !== null,
        })),
        canFinish: allStopsConfirmed(trip),
      },
    };
  }
  const own = trip?.passengers.find((passenger) => passenger.userId === user.id);
  return {
    role: 'passenger',
    companyId: state.companyId,
    nextRoute,
    openRoute: state.openRoute && {
      routeId: state.openRoute.route.id,
      route: {
        name: state.openRoute.route.name,
        kind: state.openRoute.route.kind,
        opensAt: state.openRoute.route.opensAt,
      },
      joined: state.openRoute.passengers.some((passenger) => passenger.userId === user.id),
    },
    activeTrip: trip && {
      id: trip.id,
      route: trip.route,
      startedAt: trip.startedAt.toISOString(),
      joined: own !== undefined,
      confirmed: own?.confirmedAt != null,
    },
  };
}
