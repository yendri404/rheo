// Mirrors backend/src/trips/views.ts, backend/src/companies/company.ts and backend/src/users/user.ts.
export type Role = 'driver' | 'passenger';

/** `pickup` routes collect passengers and show the driver on a map; `dropoff` routes take them home. */
export type RouteKind = 'pickup' | 'dropoff';
export type Route = { name: string; kind: RouteKind; opensAt?: string | null };
export type ScheduledRoute = { name: string; kind: RouteKind; opensAt: string | null };
export type PreConfirmedPassenger = { userId: string; name: string; address: string };
/** Route with its id, returned only to the driver so they can select which one to run. */
export type RouteOption = {
  id: string;
  name: string;
  kind: RouteKind;
  opensAt: string | null;
  confirmedPassengers: PreConfirmedPassenger[];
};

export type OpenRouteDriver = {
  routeId: string;
  route: ScheduledRoute;
  passengers: PreConfirmedPassenger[];
};

export type OpenRoutePassenger = {
  routeId: string;
  route: ScheduledRoute;
  joined: boolean;
};

export type Company = { id: string; name: string };

export type User = {
  id: string;
  email: string;
  name: string;
  address: string;
  role: Role;
  /** Companies the user is registered in, sorted by name. */
  companies: Company[];
};

export type DriverPassenger = { userId: string; name: string; address: string; confirmed: boolean };

export type DriverTrip = {
  id: string;
  route: Route;
  startedAt: string;
  passengers: DriverPassenger[];
  canFinish: boolean;
};

export type PassengerTrip = {
  id: string;
  route: Route;
  startedAt: string;
  joined: boolean;
  /** The driver confirmed this stop (picked up); cancelling is no longer allowed. */
  confirmed: boolean;
};

/** `nextRoute` is null while the company has no routes. */
export type DriverState = {
  role: 'driver';
  companyId: string;
  nextRoute: ScheduledRoute | null;
  openRoute: OpenRouteDriver | null;
  routes: RouteOption[];
  activeTrip: DriverTrip | null;
};
export type PassengerState = {
  role: 'passenger';
  companyId: string;
  nextRoute: ScheduledRoute | null;
  openRoute: OpenRoutePassenger | null;
  activeTrip: PassengerTrip | null;
};
export type TripStateView = DriverState | PassengerState;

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
  route: Route;
  status: 'active' | 'finished';
  startedAt: string;
  finishedAt: string | null;
  passengers: TripReportPassenger[];
};

export type DrivingRoute = {
  distanceMeters: number;
  durationSeconds: number;
  /** GeoJSON `[lng, lat]` coordinates along the road. */
  coordinates: [number, number][];
};

export type DrivingRouteResponse = {
  route: DrivingRoute | null;
  cached: boolean;
  reason?: 'disabled' | 'quota_exceeded' | 'unavailable';
};
