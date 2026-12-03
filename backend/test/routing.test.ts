import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/http/app.ts';
import { WsHub } from '../src/infrastructure/realtime/ws-hub.ts';
import { OpenRouteService } from '../src/routing/openrouteservice.ts';
import { routeCacheKey } from '../src/routing/polyline.ts';
import { InMemoryRouteCacheStore } from '../src/routing/route-cache.ts';
import { TripService } from '../src/trips/trip-service.ts';
import { AuthService } from '../src/users/auth-service.ts';
import { RecordingNotifier, world } from './support.ts';

const SAMPLE_COORDS: [number, number][] = [
  [-66.9146, 10.5061],
  [-66.912, 10.5075],
  [-66.91, 10.509],
];

function orsResponse(distance: number, duration: number, coordinates = SAMPLE_COORDS): Response {
  return new Response(
    JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { summary: { distance, duration } },
          geometry: { type: 'LineString', coordinates },
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/geo+json' } },
  );
}

describe('routeCacheKey', () => {
  it('quantizes nearby GPS points into the same cache key', () => {
    const a = routeCacheKey({ lat: 10.50611, lng: -66.91461 }, { lat: 10.50901, lng: -66.91001 });
    const b = routeCacheKey({ lat: 10.50614, lng: -66.91463 }, { lat: 10.50904, lng: -66.91003 });
    expect(a).toBe(b);
  });
});

describe('OpenRouteService', () => {
  it('returns disabled without calling fetch when API key is missing', async () => {
    const fetchFn = vi.fn();
    const service = new OpenRouteService({ store: new InMemoryRouteCacheStore(), fetchFn: fetchFn as unknown as typeof fetch });
    const res = await service.drivingRoute({ lat: 10.5, lng: -66.9 }, { lat: 10.51, lng: -66.91 });
    expect(res).toEqual({ route: null, cached: false, reason: 'disabled' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('calls ORS GeoJSON endpoint with [lng, lat], caches nearby lookups, and enforces the daily cap', async () => {
    const store = new InMemoryRouteCacheStore();
    const fetchFn = vi.fn(async () => orsResponse(1450.4, 240.2));
    const service = new OpenRouteService({
      apiKey: 'ors-test-key',
      store,
      dailyCap: 1,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => new Date('2026-12-03T12:00:00Z'),
    });

    const first = await service.drivingRoute({ lat: 10.50611, lng: -66.91461 }, { lat: 10.50901, lng: -66.91001 });
    expect(first.cached).toBe(false);
    expect(first.route?.distanceMeters).toBe(1450);
    expect(first.route?.durationSeconds).toBe(240);
    expect(first.route?.coordinates).toEqual(SAMPLE_COORDS);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openrouteservice.org/v2/directions/driving-car/geojson');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe('ors-test-key');
    const body = JSON.parse(init.body as string);
    expect(body.coordinates).toEqual([
      [-66.91461, 10.50611],
      [-66.91001, 10.50901],
    ]);
    expect(body.instructions).toBe(false);

    // Nearby lookup hits cache without consuming quota or calling ORS again
    const cached = await service.drivingRoute({ lat: 10.50614, lng: -66.91463 }, { lat: 10.50904, lng: -66.91003 });
    expect(cached.cached).toBe(true);
    expect(cached.route?.distanceMeters).toBe(1450);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Different origin->destination hits the daily cap (cap=1) and does NOT call ORS
    const blocked = await service.drivingRoute({ lat: 10.48, lng: -66.85 }, { lat: 10.49, lng: -66.86 });
    expect(blocked).toEqual({ route: null, cached: false, reason: 'quota_exceeded' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await store.getUsage('openrouteservice', '2026-12-03')).toBe(1);
  });

  it('supports self-hosted ORS_BASE_URL without an API key or daily cap', async () => {
    const store = new InMemoryRouteCacheStore();
    const fetchFn = vi.fn(async () => orsResponse(950, 180));
    const service = new OpenRouteService({
      baseUrl: 'http://ors:8080/ors/',
      store,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const first = await service.drivingRoute({ lat: 10.5, lng: -66.9 }, { lat: 10.51, lng: -66.91 });
    expect(first.route?.distanceMeters).toBe(950);
    expect(first.cached).toBe(false);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://ors:8080/ors/v2/directions/driving-car/geojson');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBeUndefined();

    // Unlimited: second distinct route also succeeds without hitting any quota cap
    const second = await service.drivingRoute({ lat: 10.45, lng: -66.85 }, { lat: 10.46, lng: -66.86 });
    expect(second.route?.distanceMeters).toBe(950);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('POST /routing/driving', () => {
  it('allows drivers and rejects passengers and unauthenticated callers', async () => {
    const { users, companies, trips, driver, ana } = await world();

    const hub = new WsHub();
    const tripService = new TripService({
      trips,
      users,
      companies,
      events: hub,
      notifier: new RecordingNotifier(),
    });
    const store = new InMemoryRouteCacheStore();
    const fetchFn = vi.fn(async () => orsResponse(800, 120));
    const app = await buildApp({
      users,
      companies,
      hub,
      tripService,
      authService: new AuthService(users),
      jwtSecret: '0123456789abcdef0123456789abcdef',
      routesService: new OpenRouteService({ apiKey: 'ors-test-key', store, fetchFn: fetchFn as unknown as typeof fetch }),
    });

    const driverToken = app.jwt.sign({ sub: driver.id });
    const passengerToken = app.jwt.sign({ sub: ana.id });
    const payload = { origin: { lat: 10.5, lng: -66.9 }, destination: { lat: 10.51, lng: -66.91 } };

    const unauth = await app.inject({ method: 'POST', url: '/routing/driving', payload });
    expect(unauth.statusCode).toBe(401);

    const forbidden = await app.inject({
      method: 'POST',
      url: '/routing/driving',
      headers: { authorization: `Bearer ${passengerToken}` },
      payload,
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: '/routing/driving',
      headers: { authorization: `Bearer ${driverToken}` },
      payload,
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json();
    expect(body.route.distanceMeters).toBe(800);
    expect(body.route.durationSeconds).toBe(120);
    expect(body.cached).toBe(false);

    await app.close();
  });
});
