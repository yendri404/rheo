import { afterEach, describe, expect, it } from 'vitest';
import type { buildApp } from '../src/http/app.ts';
import { LocationRelay } from '../src/location/location-relay.ts';
import { DrivingRouteService } from '../src/routing/driving-route-service.ts';
import { InMemoryRouteCacheStore } from '../src/routing/route-cache.ts';
import type { TripService } from '../src/trips/trip-service.ts';
import { appWorld } from './support.ts';

type Socket = Awaited<ReturnType<Awaited<ReturnType<typeof buildApp>>['injectWS']>>;

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function setup(routesService?: DrivingRouteService) {
  const base = await appWorld({ routesService });
  const { app, users, eureka, acme } = base;
  apps.push(app);
  // A second driver for each company, to check that positions never cross between trips.
  const passwordHash = (await users.findByEmail('driver@test.dev'))!.passwordHash;
  const second = { passwordHash, address: '', role: 'driver' as const };
  await users.create({ ...second, email: 'rival@test.dev', name: 'Rival', companyIds: [acme.id] });
  await users.create({ ...second, email: 'backup@test.dev', name: 'Backup', companyIds: [eureka.id] });

  async function login(email: string): Promise<string> {
    return (await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password: 'secret123' } })).json().token;
  }
  /** Trip calls go to Eureka unless another company is named. */
  async function post(url: string, token: string, companyId: string = eureka.id) {
    return app.inject({ method: 'POST', url: `${url}?companyId=${companyId}`, headers: { authorization: `Bearer ${token}` } });
  }
  /** Opens /ws/location, authenticates, and collects every message received. */
  async function connect(token: string) {
    const socket = await app.injectWS('/ws/location');
    const messages: any[] = [];
    let closeCode: number | null = null;
    socket.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString())));
    socket.on('close', (code: number) => (closeCode = code));
    socket.send(JSON.stringify({ type: 'auth', token }));
    await settle();
    return { socket, messages, closed: () => closeCode };
  }
  return { app, login, post, connect, acme };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const send = (socket: Socket, message: object) => socket.send(JSON.stringify(message));
const position = (lat: number, lng: number) => ({ type: 'position', lat, lng, heading: 90 });
const report = (app: Awaited<ReturnType<typeof buildApp>>, token: string | null, payload: object) =>
  app.inject({
    method: 'POST',
    url: '/location',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload,
  });

describe('driver location relay', () => {
  it('relays the driver position to passengers who joined the active trip', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);

    const anaWs = await connect(ana);
    const driverWs = await connect(driver);
    send(driverWs.socket, position(10.5, -66.9));
    await settle();

    expect(anaWs.messages).toEqual([
      { type: 'driver-position', lat: 10.5, lng: -66.9, heading: 90, at: expect.any(String), ageMs: expect.any(Number) },
    ]);
    expect(anaWs.messages[0].ageMs).toBeLessThan(1_000);
    anaWs.socket.terminate();
    driverWs.socket.terminate();
  });

  it('relays optional accuracy, speed, and simulated metadata to other driver sessions', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    await post('/trips', driver);

    const driverViewerWs = await connect(driver);
    const simulatorWs = await connect(driver);
    send(simulatorWs.socket, {
      type: 'position',
      lat: 10.5062,
      lng: -66.9144,
      heading: null,
      accuracy: 31.4,
      speed: 0,
      simulated: true,
    });
    await settle();

    expect(driverViewerWs.messages).toEqual([
      {
        type: 'driver-position',
        lat: 10.5062,
        lng: -66.9144,
        heading: null,
        accuracy: 31.4,
        speed: 0,
        simulated: true,
        at: expect.any(String),
        ageMs: expect.any(Number),
      },
    ]);
    driverViewerWs.socket.terminate();
    simulatorWs.socket.terminate();
  });

  it('never sends the position to passengers who did not join the trip', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const beto = await login('beto@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);

    const betoWs = await connect(beto);
    const driverWs = await connect(driver);
    send(driverWs.socket, position(10.5, -66.9));
    await settle();

    expect(betoWs.messages).toEqual([]);
    betoWs.socket.terminate();
    driverWs.socket.terminate();
  });

  it('sends the last known position to a passenger as soon as they connect', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const driverWs = await connect(driver);
    send(driverWs.socket, position(10.5, -66.9));
    await settle();

    await new Promise((resolve) => setTimeout(resolve, 300));
    const anaWs = await connect(ana);

    expect(anaWs.messages).toEqual([expect.objectContaining({ type: 'driver-position', lat: 10.5, lng: -66.9 })]);
    // A late joiner is told how old the position is, so their phone does not have to trust its own clock.
    expect(anaWs.messages[0].ageMs).toBeGreaterThanOrEqual(300);
    anaWs.socket.terminate();
    driverWs.socket.terminate();
  });

  it('drops positions sent while no trip is active', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const driverWs = await connect(driver);

    send(driverWs.socket, position(1, 1)); // no trip yet: must not be kept for later
    await settle();
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const anaWs = await connect(ana);
    expect(anaWs.messages).toEqual([]);

    send(driverWs.socket, position(2, 2));
    await settle();
    expect(anaWs.messages).toEqual([expect.objectContaining({ lat: 2, lng: 2 })]);
    anaWs.socket.terminate();
    driverWs.socket.terminate();
  });

  it('stops sharing once the trip is finished, even if the driver keeps sending', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const anaId = JSON.parse(Buffer.from(ana.split('.')[1]!, 'base64url').toString()).sub as string;
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const anaWs = await connect(ana);
    const driverWs = await connect(driver);
    send(driverWs.socket, position(1, 1));
    await settle();
    expect(anaWs.messages).toHaveLength(1);

    await post(`/trips/current/passengers/${anaId}/confirm`, driver);
    await post('/trips/current/finish', driver);
    send(driverWs.socket, position(2, 2));
    await settle();

    expect(anaWs.messages).toHaveLength(1);
    anaWs.socket.terminate();
    driverWs.socket.terminate();
  });

  it('ignores positions sent by passengers and malformed coordinates', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const beto = await login('beto@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    await post('/trips/current/passengers', beto);
    const anaWs = await connect(ana);
    const betoWs = await connect(beto);
    const driverWs = await connect(driver);

    send(betoWs.socket, position(5, 5)); // a passenger pretending to be the driver
    send(driverWs.socket, { type: 'position', lat: 200, lng: 0 }); // out of range
    send(driverWs.socket, { type: 'position', lat: 'x', lng: 0 });
    await settle();

    expect(anaWs.messages).toEqual([]);
    for (const ws of [anaWs, betoWs, driverWs]) ws.socket.terminate();
  });

  it('relays positions the driver reports over HTTP (background tracking)', async () => {
    const { app, login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const anaWs = await connect(ana);

    const response = await report(app, driver, { lat: 10.5, lng: -66.9, heading: null });
    await settle();

    expect(response.statusCode).toBe(204);
    expect(anaWs.messages).toEqual([
      { type: 'driver-position', lat: 10.5, lng: -66.9, heading: null, at: expect.any(String), ageMs: expect.any(Number) },
    ]);
    anaWs.socket.terminate();
  });

  it('answers 409 NO_ACTIVE_TRIP over HTTP so the phone stops tracking', async () => {
    const { app, login } = await setup();
    const driver = await login('driver@test.dev');

    const response = await report(app, driver, { lat: 10.5, lng: -66.9 });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('NO_ACTIVE_TRIP');
  });

  it('rejects HTTP reports from passengers, without a session, or with bad coordinates', async () => {
    const { app, login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const anaWs = await connect(ana);

    expect((await report(app, ana, { lat: 5, lng: 5 })).statusCode).toBe(403);
    expect((await report(app, null, { lat: 5, lng: 5 })).statusCode).toBe(401);
    expect((await report(app, 'garbage', { lat: 5, lng: 5 })).statusCode).toBe(401);
    expect((await report(app, driver, { lat: 200, lng: 0 })).statusCode).toBe(400);
    await settle();

    expect(anaWs.messages).toEqual([]);
    anaWs.socket.terminate();
  });

  it('only shares a driver position with the trip that driver started, never with another company', async () => {
    const { app, login, post, connect, acme } = await setup();
    const driver = await login('driver@test.dev');
    const rival = await login('rival@test.dev');
    const ana = await login('ana@test.dev');
    const carla = await login('carla@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    await post('/trips', rival, acme.id);
    await post('/trips/current/passengers', carla, acme.id);
    const anaWs = await connect(ana);
    const carlaWs = await connect(carla);

    // The driver also works for Acme, but Acme's running trip is the rival's.
    expect((await report(app, driver, { lat: 1, lng: 1 })).statusCode).toBe(204);
    await settle();
    expect(anaWs.messages).toEqual([expect.objectContaining({ lat: 1, lng: 1 })]);
    expect(carlaWs.messages).toEqual([]);

    expect((await report(app, rival, { lat: 2, lng: 2 })).statusCode).toBe(204);
    await settle();
    expect(carlaWs.messages).toEqual([expect.objectContaining({ lat: 2, lng: 2 })]);
    expect(anaWs.messages).toHaveLength(1);

    // A late joiner only gets the last position of their own trip.
    const lateCarla = await connect(carla);
    expect(lateCarla.messages).toEqual([expect.objectContaining({ lat: 2, lng: 2 })]);
    for (const ws of [anaWs, carlaWs, lateCarla]) ws.socket.terminate();
  });

  it('does not share the position of a driver who is not running the trip', async () => {
    const { app, login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const backup = await login('backup@test.dev');
    const ana = await login('ana@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const anaWs = await connect(ana);

    const response = await report(app, backup, { lat: 9, lng: 9 });
    await settle();

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('NO_ACTIVE_TRIP');
    expect(anaWs.messages).toEqual([]);
    anaWs.socket.terminate();
  });

  it('keeps relaying an unchanged position, so a parked driver still counts as connected', async () => {
    const { app, login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    const anaWs = await connect(ana);

    await report(app, driver, { lat: 10.5, lng: -66.9 });
    await new Promise((resolve) => setTimeout(resolve, 600)); // past the flood throttle
    await report(app, driver, { lat: 10.5, lng: -66.9 });
    await settle();

    expect(anaWs.messages).toHaveLength(2);
    expect(new Date(anaWs.messages[1].at).getTime()).toBeGreaterThan(new Date(anaWs.messages[0].at).getTime());
    anaWs.socket.terminate();
  });

  it('drops location sockets that stop answering pings and keeps the live ones', async () => {
    const relay = new LocationRelay({ activeTrips: async () => [] } as unknown as TripService);
    const socket = (alive: boolean) => {
      const listeners: Record<string, () => void> = {};
      return {
        on: (event: string, listener: () => void) => void (listeners[event] = listener),
        // A live phone answers every ping with a pong; a dead one never does.
        ping: () => (alive ? listeners.pong?.() : undefined),
        terminated: false,
        terminate() {
          this.terminated = true;
        },
        close: () => {},
      };
    };
    const live = socket(true);
    const dead = socket(false);
    const passenger = { id: 'p', email: '', name: '', address: '', role: 'passenger' as const, companies: [] };
    await relay.add(live as never, passenger);
    await relay.add(dead as never, passenger);

    relay.startHeartbeat(20);
    await new Promise((resolve) => setTimeout(resolve, 70));
    relay.close();

    expect(dead.terminated).toBe(true);
    expect(live.terminated).toBe(false);
  });

  it('closes the socket when authentication fails', async () => {
    const { connect } = await setup();
    const ws = await connect('garbage');
    await settle();
    expect(ws.closed()).toBe(4401);
  });
});

describe('passenger location relay', () => {
  it('relays waiting passenger positions to the trip driver and replays them on reconnect', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const beto = await login('beto@test.dev');
    const started = await post('/trips', driver);
    const tripId = started.json().activeTrip.id;
    await post('/trips/current/passengers', ana);
    await post('/trips/current/passengers', beto);

    const driverWs = await connect(driver);
    const anaWs = await connect(ana);
    const betoWs = await connect(beto);

    send(anaWs.socket, { type: 'passenger-position', lat: 10.501, lng: -66.911 });
    send(betoWs.socket, { type: 'passenger-position', lat: 10.502, lng: -66.912 });
    await settle();

    expect(driverWs.messages).toHaveLength(2);
    expect(driverWs.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'passenger-position', tripId, lat: 10.501, lng: -66.911 }),
        expect.objectContaining({ type: 'passenger-position', tripId, lat: 10.502, lng: -66.912 }),
      ]),
    );
    // Other passengers never receive another passenger's location.
    expect(anaWs.messages).toEqual([]);
    expect(betoWs.messages).toEqual([]);

    // Reconnecting driver receives the latest waiting passenger positions right away.
    const lateDriverWs = await connect(driver);
    expect(lateDriverWs.messages).toHaveLength(2);

    for (const ws of [driverWs, lateDriverWs, anaWs, betoWs]) ws.socket.terminate();
  });

  it('stops relaying a passenger position once the passenger is confirmed', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const anaId = JSON.parse(Buffer.from(ana.split('.')[1]!, 'base64url').toString()).sub as string;
    const started = await post('/trips', driver);
    expect(started.statusCode).toBe(201);
    await post('/trips/current/passengers', ana);

    const driverWs = await connect(driver);
    const anaWs = await connect(ana);

    await post(`/trips/current/passengers/${anaId}/confirm`, driver);
    send(anaWs.socket, { type: 'passenger-position', lat: 10.503, lng: -66.913 });
    await settle();

    expect(driverWs.messages).toEqual([]);
    for (const ws of [driverWs, anaWs]) ws.socket.terminate();
  });

  it('notifies only the targeted passenger with next-pickup and replays on reconnect', async () => {
    const { login, post, connect } = await setup();
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const beto = await login('beto@test.dev');
    const anaId = JSON.parse(Buffer.from(ana.split('.')[1]!, 'base64url').toString()).sub as string;
    const betoId = JSON.parse(Buffer.from(beto.split('.')[1]!, 'base64url').toString()).sub as string;
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    await post('/trips/current/passengers', beto);

    const driverWs = await connect(driver);
    const anaWs = await connect(ana);
    const betoWs = await connect(beto);

    send(driverWs.socket, { type: 'driver-target', userId: anaId });
    await settle();

    expect(anaWs.messages).toEqual([{ type: 'next-pickup', isNext: true }]);
    expect(betoWs.messages).toEqual([{ type: 'next-pickup', isNext: false }]);

    // Switching target notifies both passengers without leaking any userId.
    send(driverWs.socket, { type: 'driver-target', userId: betoId });
    await settle();

    expect(anaWs.messages.at(-1)).toEqual({ type: 'next-pickup', isNext: false });
    expect(betoWs.messages.at(-1)).toEqual({ type: 'next-pickup', isNext: true });

    // Reconnecting targeted passenger immediately learns they are next.
    const lateBetoWs = await connect(beto);
    expect(lateBetoWs.messages).toEqual([{ type: 'next-pickup', isNext: true }]);

    // Piggybacked targetUserId on a position frame also updates next-pickup (resilient to missed initial frames).
    send(driverWs.socket, { type: 'position', lat: 10.5, lng: -66.9, heading: 90, targetUserId: anaId });
    await settle();
    expect(anaWs.messages.at(-1)).toEqual({ type: 'next-pickup', isNext: true });
    expect(betoWs.messages.at(-1)).toEqual({ type: 'next-pickup', isNext: false });

    for (const ws of [driverWs, anaWs, betoWs, lateBetoWs]) ws.socket.terminate();
  });
});

describe('pickup ETA relay', () => {
  function mockRoutesService(options: { durationSeconds?: number; fail?: boolean } = {}) {
    let calls = 0;
    const service = new DrivingRouteService({
      enabled: true,
      valhallaUrl: '',
      store: new InMemoryRouteCacheStore(),
      fetchFn: async () => {
        calls += 1;
        if (options.fail) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            code: 'Ok',
            routes: [
              {
                distance: 1200,
                duration: options.durationSeconds ?? 185,
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [-66.9, 10.5],
                    [-66.911, 10.501],
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    return { service, calls: () => calls };
  }

  it('pushes ETA to the targeted passenger, replays it on reconnect, and respects request-eta cooldown', async () => {
    const { service, calls } = mockRoutesService({ durationSeconds: 185 });
    const { login, post, connect } = await setup(service);
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const beto = await login('beto@test.dev');
    const anaId = JSON.parse(Buffer.from(ana.split('.')[1]!, 'base64url').toString()).sub as string;
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);
    await post('/trips/current/passengers', beto);

    const driverWs = await connect(driver);
    const anaWs = await connect(ana);
    const betoWs = await connect(beto);

    send(driverWs.socket, position(10.5, -66.9));
    send(anaWs.socket, { type: 'passenger-position', lat: 10.501, lng: -66.911 });
    await settle();

    send(driverWs.socket, { type: 'driver-target', userId: anaId });
    await settle();

    const anaPickupMessages = anaWs.messages.filter((m) => m.type === 'next-pickup');
    expect(anaPickupMessages).toEqual([
      { type: 'next-pickup', isNext: true },
      { type: 'next-pickup', isNext: true, etaSeconds: 185, ageMs: 0 },
    ]);
    expect(betoWs.messages.filter((m) => m.type === 'next-pickup')).toEqual([{ type: 'next-pickup', isNext: false }]);
    expect(calls()).toBe(1);

    // Reconnecting targeted passenger receives replayed ETA with ageMs >= 0.
    const lateAnaWs = await connect(ana);
    expect(lateAnaWs.messages).toContainEqual({
      type: 'next-pickup',
      isNext: true,
      etaSeconds: 185,
      ageMs: expect.any(Number),
    });

    // Non-targeted passenger's request-eta is ignored.
    const betoBefore = betoWs.messages.length;
    send(betoWs.socket, { type: 'request-eta' });
    await settle();
    expect(betoWs.messages).toHaveLength(betoBefore);

    // Targeted passenger's request-eta responds cleanly; second request within cooldown uses cached ETA without extra upstream calls.
    send(anaWs.socket, { type: 'request-eta' });
    await settle();
    expect(calls()).toBe(1);
    expect(anaWs.messages.at(-1)).toEqual({ type: 'next-pickup', isNext: true, etaSeconds: 185, ageMs: 0 });

    send(anaWs.socket, { type: 'request-eta' });
    await settle();
    expect(calls()).toBe(1);
    expect(anaWs.messages.at(-1)).toEqual({
      type: 'next-pickup',
      isNext: true,
      etaSeconds: 185,
      ageMs: expect.any(Number),
    });

    for (const ws of [driverWs, anaWs, betoWs, lateAnaWs]) ws.socket.terminate();
  });

  it('replies with etaSeconds: null on request-eta when routing is unavailable', async () => {
    const { service } = mockRoutesService({ fail: true });
    const { login, post, connect } = await setup(service);
    const driver = await login('driver@test.dev');
    const ana = await login('ana@test.dev');
    const anaId = JSON.parse(Buffer.from(ana.split('.')[1]!, 'base64url').toString()).sub as string;
    await post('/trips', driver);
    await post('/trips/current/passengers', ana);

    const driverWs = await connect(driver);
    const anaWs = await connect(ana);
    send(driverWs.socket, position(10.5, -66.9));
    send(anaWs.socket, { type: 'passenger-position', lat: 10.501, lng: -66.911 });
    await settle();

    send(driverWs.socket, { type: 'driver-target', userId: anaId });
    await settle();

    send(anaWs.socket, { type: 'request-eta' });
    await settle();

    expect(anaWs.messages.at(-1)).toEqual({ type: 'next-pickup', isNext: true, etaSeconds: null });
    for (const ws of [driverWs, anaWs]) ws.socket.terminate();
  });
});
