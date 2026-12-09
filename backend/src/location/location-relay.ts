import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { AppError } from '../shared/app-error.ts';
import type { ActiveTrip } from '../trips/trip.ts';
import type { TripService } from '../trips/trip-service.ts';
import { isMember, type User } from '../users/user.ts';

/**
 * Live driver location, isolated from the trip flow: positions live only in memory (never in the
 * database), are relayed only while a trip is active, and only to passengers who joined that trip.
 * With several companies running at once, a driver's position only reaches the trips they started.
 */

const WS_AUTH_TIMEOUT_MS = 5_000;
const WS_UNAUTHORIZED = 4401;
/** Drop updates that arrive faster than this, so a buggy client cannot flood passengers. */
const MIN_INTERVAL_MS = 500;

const authMessage = z.object({ type: z.literal('auth'), token: z.string() });
const positionFields = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  heading: z.number().min(0).max(360).nullish(),
});
const positionMessage = positionFields.extend({
  type: z.literal('position'),
  targetUserId: z.string().nullable().optional(),
  simulated: z.boolean().optional(),
});
const driverTargetMessage = z.object({
  type: z.literal('driver-target'),
  userId: z.string().nullable(),
});
const passengerPositionMessage = z.object({
  type: z.literal('passenger-position'),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  heading: z.number().min(0).max(360).nullish(),
});

export type PositionReport = z.infer<typeof positionFields>;
/** `relayed`/`throttled` both mean "keep sending"; `no-trip` means the driver should stop tracking. */
export type ReportOutcome = 'relayed' | 'throttled' | 'no-trip';

type DriverPosition = { lat: number; lng: number; heading: number | null; at: Date; simulated: boolean };
type PassengerPosition = { userId: string; lat: number; lng: number; heading: number | null; at: Date };
type Client = { socket: WebSocket; user: User; alive: boolean };

export function canSeeDriver(trip: ActiveTrip | null, user: User): trip is ActiveTrip {
  return trip !== null && user.role === 'passenger' && trip.passengers.some((passenger) => passenger.userId === user.id);
}

export function isWaitingPassenger(trip: ActiveTrip, user: User): boolean {
  return (
    user.role === 'passenger' &&
    trip.passengers.some((passenger) => passenger.userId === user.id && passenger.confirmedAt === null)
  );
}

/** Trips started before drivers were recorded belong to any driver of their company. */
export function drives(trip: ActiveTrip, driver: User): boolean {
  if (trip.driverId !== null) return trip.driverId === driver.id;
  return isMember(driver, trip.companyId);
}

export class LocationRelay {
  readonly #clients = new Set<Client>();
  readonly #tripService: TripService;
  /** Latest driver position per running trip. */
  readonly #last = new Map<string, DriverPosition>();
  /** Active target passenger id per running trip (who the driver is heading to next). */
  readonly #target = new Map<string, string | null>();
  /** Latest passenger positions per running trip, keyed by tripId -> userId. */
  readonly #passengerLast = new Map<string, Map<string, PassengerPosition>>();
  /** Time of the latest accepted report per driver, for throttling. */
  readonly #reportedAt = new Map<string, number>();
  /** Time of the latest accepted report per passenger, for throttling. */
  readonly #passengerReportedAt = new Map<string, number>();
  #heartbeat: NodeJS.Timeout | undefined;

  constructor(tripService: TripService) {
    this.#tripService = tripService;
  }

  async add(socket: WebSocket, user: User): Promise<void> {
    const client: Client = { socket, user, alive: true };
    this.#clients.add(client);
    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('close', () => this.#clients.delete(client));
    if (user.role === 'driver') {
      socket.on('message', (raw) => {
        this.#onDriverMessage(user, raw.toString(), socket).catch(() => {});
      });
      // Replay the latest positions of waiting passengers (and any existing driver position from another session).
      for (const trip of await this.#tripService.activeTrips()) {
        if (!drives(trip, user)) continue;
        const lastDriver = this.#last.get(trip.id);
        if (lastDriver) send(client, lastDriver);
        const byPassenger = this.#passengerLast.get(trip.id);
        if (!byPassenger) continue;
        for (const [userId, pos] of byPassenger) {
          const waiting = trip.passengers.some((p) => p.userId === userId && p.confirmedAt === null);
          if (waiting) sendPassengerPosition(client, trip.id, pos);
          else byPassenger.delete(userId);
        }
      }
      return;
    }
    socket.on('message', (raw) => {
      this.#onPassengerPosition(user, raw.toString()).catch(() => {});
    });
    // Late joiners see the driver right away instead of waiting for the next update.
    for (const trip of await this.#tripService.activeTrips()) {
      if (!canSeeDriver(trip, user)) continue;
      const last = this.#last.get(trip.id);
      if (last) send(client, last);
      const targetUserId = this.#target.get(trip.id);
      if (targetUserId !== undefined) {
        sendNextPickup(client, targetUserId === user.id && isWaitingPassenger(trip, user));
      }
    }
  }

  /**
   * Pings every client. The traffic keeps proxies and mobile carriers from cutting a socket that is
   * quiet between positions, and phones that stopped answering (lost signal) are dropped.
   */
  startHeartbeat(intervalMs = 25_000): void {
    this.#heartbeat = setInterval(() => {
      for (const client of this.#clients) {
        if (!client.alive) {
          client.socket.terminate();
          this.#clients.delete(client);
          continue;
        }
        client.alive = false;
        client.socket.ping();
      }
    }, intervalMs);
    this.#heartbeat.unref();
  }

  close(): void {
    clearInterval(this.#heartbeat);
    for (const { socket } of this.#clients) socket.close(1001, 'Server shutting down');
    this.#clients.clear();
  }

  /** Shared by the WebSocket and the HTTP endpoint the phone uses while the app is in the background. */
  async report(
    driver: User,
    position: PositionReport & { simulated?: boolean },
    senderSocket?: WebSocket,
  ): Promise<ReportOutcome> {
    const now = new Date();
    const previous = this.#reportedAt.get(driver.id);
    if (previous !== undefined && now.getTime() - previous < MIN_INTERVAL_MS) return 'throttled';

    const active = await this.#tripService.activeTrips();
    // Nothing is kept for trips that are over.
    for (const tripId of this.#last.keys()) {
      if (!active.some((trip) => trip.id === tripId)) this.#last.delete(tripId);
    }
    const own = active.filter((trip) => drives(trip, driver));
    if (own.length === 0) {
      this.#reportedAt.delete(driver.id); // Nothing to share outside a trip.
      return 'no-trip';
    }

    this.#reportedAt.set(driver.id, now.getTime());
    const { lat, lng, heading, simulated } = position;
    const last: DriverPosition = { lat, lng, heading: heading ?? null, at: now, simulated: Boolean(simulated) };
    for (const trip of own) {
      this.#last.set(trip.id, last);
      for (const client of this.#clients) {
        if (canSeeDriver(trip, client.user) || (client.user.id === driver.id && client.socket !== senderSocket)) {
          send(client, last);
        }
      }
    }
    return 'relayed';
  }

  async #onDriverMessage(driver: User, raw: string, senderSocket?: WebSocket): Promise<void> {
    const json = safeJson(raw);
    const pos = positionMessage.safeParse(json);
    if (pos.success) {
      await this.report(driver, pos.data, senderSocket);
      if (pos.data.targetUserId !== undefined) {
        await this.reportTarget(driver, pos.data.targetUserId);
      }
      return;
    }
    const target = driverTargetMessage.safeParse(json);
    if (target.success) {
      await this.reportTarget(driver, target.data.userId);
    }
  }

  async reportTarget(driver: User, targetUserId: string | null): Promise<void> {
    const active = await this.#tripService.activeTrips();
    for (const tripId of this.#target.keys()) {
      if (!active.some((trip) => trip.id === tripId)) this.#target.delete(tripId);
    }
    const own = active.filter((trip) => drives(trip, driver));
    for (const trip of own) {
      const validTarget =
        targetUserId !== null &&
        trip.passengers.some((p) => p.userId === targetUserId && p.confirmedAt === null)
          ? targetUserId
          : null;
      const previous = this.#target.get(trip.id);
      if (previous === validTarget) continue;
      this.#target.set(trip.id, validTarget);
      for (const client of this.#clients) {
        if (canSeeDriver(trip, client.user)) {
          sendNextPickup(client, validTarget === client.user.id);
        }
      }
    }
  }

  async reportPassenger(passenger: User, position: { lat: number; lng: number; heading?: number | null }): Promise<ReportOutcome> {
    const now = new Date();
    const previous = this.#passengerReportedAt.get(passenger.id);
    if (previous !== undefined && now.getTime() - previous < MIN_INTERVAL_MS) return 'throttled';

    const active = await this.#tripService.activeTrips();
    for (const tripId of this.#passengerLast.keys()) {
      if (!active.some((trip) => trip.id === tripId)) this.#passengerLast.delete(tripId);
    }
    const waitingTrips = active.filter((trip) => isWaitingPassenger(trip, passenger));
    if (waitingTrips.length === 0) {
      this.#passengerReportedAt.delete(passenger.id);
      return 'no-trip';
    }

    this.#passengerReportedAt.set(passenger.id, now.getTime());
    const entry: PassengerPosition = {
      userId: passenger.id,
      lat: position.lat,
      lng: position.lng,
      heading: position.heading ?? null,
      at: now,
    };
    for (const trip of waitingTrips) {
      let byPassenger = this.#passengerLast.get(trip.id);
      if (!byPassenger) {
        byPassenger = new Map();
        this.#passengerLast.set(trip.id, byPassenger);
      }
      byPassenger.set(passenger.id, entry);
      for (const client of this.#clients) {
        if (client.user.role === 'driver' && drives(trip, client.user)) {
          sendPassengerPosition(client, trip.id, entry);
        }
      }
    }
    return 'relayed';
  }

  async #onPassengerPosition(passenger: User, raw: string): Promise<void> {
    const parsed = passengerPositionMessage.safeParse(safeJson(raw));
    if (parsed.success) await this.reportPassenger(passenger, parsed.data);
  }
}

function send(client: Client, position: DriverPosition): void {
  if (client.socket.readyState !== client.socket.OPEN) return;
  const { lat, lng, heading, at, simulated } = position;
  // `ageMs` lets the phone judge freshness without its clock having to match the server's.
  const ageMs = Math.max(0, Date.now() - at.getTime());
  client.socket.send(
    JSON.stringify({
      type: 'driver-position',
      lat,
      lng,
      heading,
      at: at.toISOString(),
      ageMs,
      ...(simulated ? { simulated: true } : {}),
    }),
  );
}

function sendPassengerPosition(client: Client, tripId: string, position: PassengerPosition): void {
  if (client.socket.readyState !== client.socket.OPEN) return;
  const { userId, lat, lng, heading, at } = position;
  const ageMs = Math.max(0, Date.now() - at.getTime());
  client.socket.send(
    JSON.stringify({ type: 'passenger-position', tripId, userId, lat, lng, heading, at: at.toISOString(), ageMs }),
  );
}

function sendNextPickup(client: Client, isNext: boolean): void {
  if (client.socket.readyState !== client.socket.OPEN) return;
  client.socket.send(JSON.stringify({ type: 'next-pickup', isNext }));
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * `/ws/location`: same first-message auth as `/ws`. Drivers send positions; passengers receive them.
 * `POST /location`: the same driver report over HTTP, for the background task (a locked phone
 * suspends WebSockets). It answers 409 NO_ACTIVE_TRIP so the phone stops tracking on its own.
 */
export function registerLocationRoutes(
  app: FastifyInstance,
  deps: { authenticate: (token: string) => Promise<User>; tripService: TripService },
): void {
  const relay = new LocationRelay(deps.tripService);
  relay.startHeartbeat();

  app.get('/ws/location', { websocket: true }, (socket) => {
    const timeout = setTimeout(() => socket.close(WS_UNAUTHORIZED, 'Authentication timeout'), WS_AUTH_TIMEOUT_MS);
    socket.once('message', async (raw) => {
      clearTimeout(timeout);
      try {
        const { token } = authMessage.parse(safeJson(raw.toString()));
        await relay.add(socket, await deps.authenticate(token));
      } catch {
        socket.close(WS_UNAUTHORIZED, 'Unauthorized');
      }
    });
    socket.once('close', () => clearTimeout(timeout));
  });

  app.post('/location', async (request, reply) => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError('UNAUTHENTICATED', 'Missing session.');
    const user = await deps.authenticate(header.slice('Bearer '.length));
    if (user.role !== 'driver') throw new AppError('FORBIDDEN', 'Only the driver shares a location.');
    const outcome = await relay.report(user, positionFields.parse(request.body));
    if (outcome === 'no-trip') throw new AppError('NO_ACTIVE_TRIP', 'No active trip.');
    return reply.status(204).send();
  });

  app.addHook('onClose', async () => relay.close());
}
