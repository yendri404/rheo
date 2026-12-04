import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../shared/app-error.ts';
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
  },
): void {
  app.post('/routing/driving', async (request) => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError('UNAUTHENTICATED', 'Missing session.');
    const user = await deps.authenticate(header.slice('Bearer '.length));
    if (user.role !== 'driver') throw new AppError('FORBIDDEN', 'Only drivers can request driving routes.');
    const { origin, destination } = drivingRouteBody.parse(request.body);
    return deps.routesService.drivingRoute(origin, destination);
  });
}
