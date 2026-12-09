import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isWaitingPassenger } from '../location/location-relay.ts';
import { AppError } from '../shared/app-error.ts';
import type { TripService } from '../trips/trip-service.ts';
import type { User } from '../users/user.ts';
import type { DrivingRouteService } from './driving-route-service.ts';

const latLng = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

const drivingRouteBody = z.object({
  origin: latLng,
  destination: latLng,
});

export function registerRoutingRoutes(
  app: FastifyInstance,
  deps: {
    authenticate: (token: string) => Promise<User>;
    routesService: DrivingRouteService;
    tripService: TripService;
  },
): void {
  app.post('/routing/driving', async (request) => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError('UNAUTHENTICATED', 'Missing session.');
    const user = await deps.authenticate(header.slice('Bearer '.length));
    if (user.role !== 'driver') {
      const active = await deps.tripService.activeTrips();
      const waitingOnPickup = active.some(
        (trip) => trip.route.kind === 'pickup' && isWaitingPassenger(trip, user),
      );
      if (!waitingOnPickup) {
        throw new AppError('FORBIDDEN', 'Only drivers or waiting pickup passengers can request driving routes.');
      }
    }
    const { origin, destination } = drivingRouteBody.parse(request.body);
    return deps.routesService.drivingRoute(origin, destination);
  });
}
