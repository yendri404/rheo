import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { DrivingRouteService } from '../routing/driving-route-service.ts';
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
const DEFAULT_ETA_REFRESH_COOLDOWN_MS = 15_000;
const DEFAULT_ETA_PERIODIC_REFRESH_MS = 25_000;

const authMessage = z.object({ type: z.literal('auth'), token: z.string() });
const positionFields = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  heading: z.number().min(0).max(360).nullish(),
  accuracy: z.number().min(0).max(10_000).nullish(),
  speed: z.number().min(0).max(200).nullish(),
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
const requestEtaMessage = z.object({
  type: z.literal('request-eta'),
});

export type PositionReport = z.infer<typeof positionFields>;
/** `relayed`/`throttled` both mean "keep sending"; `no-trip` means the driver should stop tracking. */
export type ReportOutcome = 'relayed' | 'throttled' | 'no-trip';

type DriverPosition = {
  lat: number;
  lng: number;
  heading: number | null;
  accuracy: number | null;
  speed: number | null;
  at: Date;
  simulated: boolean;
};
type PassengerPosition = { userId: string; lat: number; lng: number; heading: number | null; at: Date };
type TripEta = { targetUserId: string; etaSeconds: number; computedAt: Date };
type Client = { socket: WebSocket; user: User; alive: boolean };
export type LocationRelayOptions = {
  routesService?: DrivingRouteService;
  etaRefreshCooldownMs?: number;
  etaPeriodicRefreshMs?: number;
  now?: () => number;
};

function canSeeDriver(trip: ActiveTrip | null, user: User): trip is ActiveTrip {
  return trip !== null && user.role === 'passenger' && trip.passengers.some((passenger) => passenger.userId === user.id);
}

export function isWaitingPassenger(trip: ActiveTrip, user: User): boolean {
  return (
    user.role === 'passenger' &&
    trip.passengers.some((passenger) => passenger.userId === user.id && passenger.confirmedAt === null)
  );
}

/** Trips started before drivers were recorded belong to any driver of their company. */
function drives(trip: ActiveTrip, driver: User): boolean {
  if (trip.driverId !== null) return trip.driverId === driver.id;
  return isMember(driver, trip.companyId);
}

export class LocationRelay {
  readonly #clients = new Set<Client>();
  /** Sockets indexed by userId so broadcasts target only trip participants in O(participants). */
  readonly #clientsByUser = new Map<string, Set<Client>>();
  readonly #tripService: TripService;
  readonly #routesService: DrivingRouteService | undefined;
  readonly #etaRefreshCooldownMs: number;
  readonly #etaPeriodicRefreshMs: number;
  readonly #now: () => number;
  /** Latest driver position per running trip. */
  readonly #last = new Map<string, DriverPosition>();
  /** Active target passenger id per running trip (who the driver is heading to next). */
  readonly #target = new Map<string, string | null>();
  /** Latest computed ETA per running trip. */
  readonly #eta = new Map<string, TripEta>();
  /** In-flight ETA lookups keyed by `${tripId}:${targetUserId}` to deduplicate concurrent requests. */
  readonly #etaInFlight = new Map<string, Promise<void>>();
  /** Last accepted client `request-eta` timestamp keyed by `${tripId}:${userId}`. */
  readonly #etaRequestedAt = new Map<string, number>();
  /** Latest passenger positions per running trip, keyed by tripId -> userId. */
  readonly #passengerLast = new Map<string, Map<string, PassengerPosition>>();
  /** Time of the latest accepted report per driver, for throttling. */
  readonly #reportedAt = new Map<string, number>();
  /** Time of the latest accepted report per passenger, for throttling. */
  readonly #passengerReportedAt = new Map<string, number>();
  #heartbeat: NodeJS.Timeout | undefined;

  constructor(tripService: TripService, options?: LocationRelayOptions) {
    this.#tripService = tripService;
    this.#routesService = options?.routesService;
    this.#etaRefreshCooldownMs = options?.etaRefreshCooldownMs ?? DEFAULT_ETA_REFRESH_COOLDOWN_MS;
    this.#etaPeriodicRefreshMs = options?.etaPeriodicRefreshMs ?? DEFAULT_ETA_PERIODIC_REFRESH_MS;
    this.#now = options?.now ?? (() => Date.now());
  }

  #trackClient(client: Client): void {
    this.#clients.add(client);
    let bucket = this.#clientsByUser.get(client.user.id);
    if (!bucket) {
      bucket = new Set();
      this.#clientsByUser.set(client.user.id, bucket);
    }
    bucket.add(client);
  }

  #untrackClient(client: Client): void {
    this.#clients.delete(client);
    const bucket = this.#clientsByUser.get(client.user.id);
    if (!bucket) return;
    bucket.delete(client);
    if (bucket.size === 0) this.#clientsByUser.delete(client.user.id);
  }

  async add(socket: WebSocket, user: User): Promise<void> {
    const client: Client = { socket, user, alive: true };
    this.#trackClient(client);
    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('close', () => this.#untrackClient(client));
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
      this.#onPassengerMessage(user, raw.toString(), client).catch(() => {});
    });
    // Late joiners see the driver right away instead of waiting for the next update.
    for (const trip of await this.#tripService.activeTrips()) {
      if (!canSeeDriver(trip, user)) continue;
      const last = this.#last.get(trip.id);
      if (last) send(client, last);
      const targetUserId = this.#target.get(trip.id);
      if (targetUserId !== undefined) {
        const isNext = targetUserId === user.id && isWaitingPassenger(trip, user);
        const cached = isNext ? this.#eta.get(trip.id) : undefined;
        if (isNext && cached && cached.targetUserId === user.id) {
          sendNextPickup(client, true, {
            etaSeconds: cached.etaSeconds,
            ageMs: Math.max(0, this.#now() - cached.computedAt.getTime()),
          });
        } else {
          sendNextPickup(client, isNext);
        }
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
          this.#untrackClient(client);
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
    this.#clientsByUser.clear();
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
      if (!active.some((trip) => trip.id === tripId)) {
        this.#last.delete(tripId);
        this.#eta.delete(tripId);
      }
    }
    const own = active.filter((trip) => drives(trip, driver));
    if (own.length === 0) {
      this.#reportedAt.delete(driver.id); // Nothing to share outside a trip.
      return 'no-trip';
    }

    this.#reportedAt.set(driver.id, now.getTime());
    const { lat, lng, heading, accuracy, speed, simulated } = position;
    const last: DriverPosition = {
      lat,
      lng,
      heading: heading ?? null,
      accuracy: accuracy ?? null,
      speed: speed ?? null,
      at: now,
      simulated: Boolean(simulated),
    };
    const payload = serializeDriverPosition(last);
    const driverSessions = this.#clientsByUser.get(driver.id);
    for (const trip of own) {
      this.#last.set(trip.id, last);
      for (const passenger of trip.passengers) {
        const sessions = this.#clientsByUser.get(passenger.userId);
        if (!sessions) continue;
        for (const client of sessions) {
          if (client.user.role === 'passenger') sendRaw(client, payload);
        }
      }
      if (driverSessions) {
        for (const client of driverSessions) {
          if (client.socket !== senderSocket) sendRaw(client, payload);
        }
      }
      this.#maybeRefreshEta(trip).catch(() => {});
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
      if (!active.some((trip) => trip.id === tripId)) {
        this.#target.delete(tripId);
        this.#eta.delete(tripId);
      }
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
      this.#eta.delete(trip.id);
      const notNextPayload = JSON.stringify({ type: 'next-pickup', isNext: false });
      const isNextPayload = JSON.stringify({ type: 'next-pickup', isNext: true });
      for (const passenger of trip.passengers) {
        const sessions = this.#clientsByUser.get(passenger.userId);
        if (!sessions) continue;
        const msg = validTarget === passenger.userId ? isNextPayload : notNextPayload;
        for (const client of sessions) {
          if (client.user.role === 'passenger') sendRaw(client, msg);
        }
      }
      if (validTarget !== null) {
        this.#refreshEta(trip, validTarget, { replyIfUnavailable: false }).catch(() => {});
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
      const payload = serializePassengerPosition(trip.id, entry);
      if (trip.driverId !== null) {
        const driverSessions = this.#clientsByUser.get(trip.driverId);
        if (driverSessions) {
          for (const client of driverSessions) {
            if (client.user.role === 'driver') sendRaw(client, payload);
          }
        }
      } else {
        for (const client of this.#clients) {
          if (client.user.role === 'driver' && drives(trip, client.user)) {
            sendRaw(client, payload);
          }
        }
      }
      if (this.#target.get(trip.id) === passenger.id) {
        this.#maybeRefreshEta(trip).catch(() => {});
      }
    }
    return 'relayed';
  }

  async #onPassengerMessage(passenger: User, raw: string, client: Client): Promise<void> {
    const json = safeJson(raw);
    const parsed = passengerPositionMessage.safeParse(json);
    if (parsed.success) {
      await this.reportPassenger(passenger, parsed.data);
      return;
    }
    const requestEta = requestEtaMessage.safeParse(json);
    if (requestEta.success) {
      await this.#handleRequestEta(passenger, client);
    }
  }

  async #maybeRefreshEta(trip: ActiveTrip): Promise<void> {
    if (!this.#routesService?.enabled) return;
    const targetUserId = this.#target.get(trip.id);
    if (!targetUserId) return;
    if (!this.#last.get(trip.id) || !this.#passengerLast.get(trip.id)?.get(targetUserId)) return;
    const cached = this.#eta.get(trip.id);
    if (
      !cached ||
      cached.targetUserId !== targetUserId ||
      this.#now() - cached.computedAt.getTime() >= this.#etaPeriodicRefreshMs
    ) {
      await this.#refreshEta(trip, targetUserId, { replyIfUnavailable: false });
    }
  }

  async #handleRequestEta(passenger: User, client: Client): Promise<void> {
    const active = await this.#tripService.activeTrips();
    const trip = active.find((t) => isWaitingPassenger(t, passenger) && this.#target.get(t.id) === passenger.id);
    if (!trip) return;

    const cooldownKey = `${trip.id}:${passenger.id}`;
    const now = this.#now();
    const lastRequested = this.#etaRequestedAt.get(cooldownKey);
    if (lastRequested !== undefined && now - lastRequested < this.#etaRefreshCooldownMs) {
      const cached = this.#eta.get(trip.id);
      if (cached && cached.targetUserId === passenger.id) {
        sendNextPickup(client, true, {
          etaSeconds: cached.etaSeconds,
          ageMs: Math.max(0, now - cached.computedAt.getTime()),
        });
      } else {
        sendNextPickup(client, true, { etaSeconds: null });
      }
      return;
    }

    this.#etaRequestedAt.set(cooldownKey, now);
    await this.#refreshEta(trip, passenger.id, { replyIfUnavailable: true, targetClient: client });
  }

  async #refreshEta(
    trip: ActiveTrip,
    targetUserId: string,
    opts: { replyIfUnavailable: boolean; targetClient?: Client },
  ): Promise<void> {
    const driverPos = this.#last.get(trip.id);
    const passengerPos = this.#passengerLast.get(trip.id)?.get(targetUserId);
    if (!this.#routesService?.enabled || !driverPos || !passengerPos) {
      if (opts.replyIfUnavailable && opts.targetClient) {
        sendNextPickup(opts.targetClient, true, { etaSeconds: null });
      }
      return;
    }

    const inFlightKey = `${trip.id}:${targetUserId}`;
    const existing = this.#etaInFlight.get(inFlightKey);
    if (existing) {
      await existing;
      if (opts.replyIfUnavailable && opts.targetClient && this.#target.get(trip.id) === targetUserId) {
        const cached = this.#eta.get(trip.id);
        if (cached && cached.targetUserId === targetUserId) {
          sendNextPickup(opts.targetClient, true, {
            etaSeconds: cached.etaSeconds,
            ageMs: Math.max(0, this.#now() - cached.computedAt.getTime()),
          });
        } else {
          sendNextPickup(opts.targetClient, true, { etaSeconds: null });
        }
      }
      return;
    }

    const pending = (async () => {
      const res = await this.#routesService!.drivingRoute(driverPos, passengerPos);
      if (this.#target.get(trip.id) !== targetUserId) return;
      if (res.route) {
        const entry: TripEta = {
          targetUserId,
          etaSeconds: Math.max(0, Math.round(res.route.durationSeconds)),
          computedAt: new Date(this.#now()),
        };
        this.#eta.set(trip.id, entry);
        const sessions = this.#clientsByUser.get(targetUserId);
        if (sessions && trip.passengers.some((p) => p.userId === targetUserId)) {
          const msg = JSON.stringify({ type: 'next-pickup', isNext: true, etaSeconds: entry.etaSeconds, ageMs: 0 });
          for (const c of sessions) {
            if (c.user.role === 'passenger') sendRaw(c, msg);
          }
        }
      } else if (opts.replyIfUnavailable && opts.targetClient) {
        sendNextPickup(opts.targetClient, true, { etaSeconds: null });
      }
    })().finally(() => {
      this.#etaInFlight.delete(inFlightKey);
    });

    this.#etaInFlight.set(inFlightKey, pending);
    await pending;
  }
}

function sendRaw(client: Client, payload: string): void {
  if (client.socket.readyState !== client.socket.OPEN) return;
  client.socket.send(payload);
}

function serializeDriverPosition(position: DriverPosition): string {
  const { lat, lng, heading, accuracy, speed, at, simulated } = position;
  // `ageMs` lets the phone judge freshness without its clock having to match the server's.
  const ageMs = Math.max(0, Date.now() - at.getTime());
  return JSON.stringify({
    type: 'driver-position',
    lat,
    lng,
    heading,
    ...(accuracy !== null ? { accuracy } : {}),
    ...(speed !== null ? { speed } : {}),
    at: at.toISOString(),
    ageMs,
    ...(simulated ? { simulated: true } : {}),
  });
}

function send(client: Client, position: DriverPosition): void {
  sendRaw(client, serializeDriverPosition(position));
}

function serializePassengerPosition(tripId: string, position: PassengerPosition): string {
  const { userId, lat, lng, heading, at } = position;
  const ageMs = Math.max(0, Date.now() - at.getTime());
  return JSON.stringify({
    type: 'passenger-position',
    tripId,
    userId,
    lat,
    lng,
    heading,
    at: at.toISOString(),
    ageMs,
  });
}

function sendPassengerPosition(client: Client, tripId: string, position: PassengerPosition): void {
  sendRaw(client, serializePassengerPosition(tripId, position));
}

function sendNextPickup(
  client: Client,
  isNext: boolean,
  eta?: { etaSeconds: number | null; ageMs?: number },
): void {
  if (client.socket.readyState !== client.socket.OPEN) return;
  if (!isNext || eta === undefined) {
    client.socket.send(JSON.stringify({ type: 'next-pickup', isNext }));
    return;
  }
  if (eta.etaSeconds === null) {
    client.socket.send(JSON.stringify({ type: 'next-pickup', isNext: true, etaSeconds: null }));
    return;
  }
  client.socket.send(
    JSON.stringify({ type: 'next-pickup', isNext: true, etaSeconds: eta.etaSeconds, ageMs: eta.ageMs ?? 0 }),
  );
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
  deps: { authenticate: (token: string) => Promise<User>; tripService: TripService; routesService?: DrivingRouteService },
): void {
  const relay = new LocationRelay(deps.tripService, { routesService: deps.routesService });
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
