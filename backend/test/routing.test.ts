import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/http/app.ts';
import { WsHub } from '../src/infrastructure/realtime/ws-hub.ts';
import { DrivingRouteService } from '../src/routing/driving-route-service.ts';
import { decodePolyline, routeCacheKey } from '../src/routing/polyline.ts';
import { InMemoryRouteCacheStore } from '../src/routing/route-cache.ts';
import { TripService } from '../src/trips/trip-service.ts';
import { AuthService } from '../src/users/auth-service.ts';
import { RecordingNotifier, world } from './support.ts';

const SAMPLE_COORDS: [number, number][] = [
  [-66.9146, 10.5061],
  [-66.912, 10.5075],
  [-66.91, 10.509],
];

// Encodes `[lng, lat][]` with the given precision (1e6 for Valhalla polyline6).
function encodePolyline(coords: [number, number][], precision = 1e6): string {
  const encodeValue = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let out = '';
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    out += String.fromCharCode(n + 63);
    return out;
  };
  let prevLat = 0;
  let prevLng = 0;
  let out = '';
  for (const [lng, lat] of coords) {
    const iLat = Math.round(lat * precision);
    const iLng = Math.round(lng * precision);
    out += encodeValue(iLat - prevLat) + encodeValue(iLng - prevLng);
    prevLat = iLat;
    prevLng = iLng;
  }
  return out;
}

function osrmResponse(distance: number, duration: number, coordinates = SAMPLE_COORDS): Response {
  return new Response(
    JSON.stringify({
      code: 'Ok',
      routes: [{ distance, duration, geometry: { type: 'LineString', coordinates } }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function valhallaResponse(lengthKm: number, timeSec: number, coordinates = SAMPLE_COORDS): Response {
  return new Response(
    JSON.stringify({
      trip: {
        summary: { length: lengthKm, time: timeSec },
        legs: [{ shape: encodePolyline(coordinates, 1e6) }],
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('polyline & cache key', () => {
  it('decodes Valhalla polyline6 into GeoJSON [lng, lat] pairs', () => {
    const encoded = encodePolyline(SAMPLE_COORDS, 1e6);
    const decoded = decodePolyline(encoded, 1e6);
    expect(decoded).toHaveLength(3);
    expect(decoded[0]![0]).toBeCloseTo(-66.9146, 5);
    expect(decoded[0]![1]).toBeCloseTo(10.5061, 5);
    expect(decoded[2]![0]).toBeCloseTo(-66.91, 5);
    expect(decoded[2]![1]).toBeCloseTo(10.509, 5);
  });

  it('quantizes nearby GPS points into the same cache key', () => {
    const a = routeCacheKey({ lat: 10.50611, lng: -66.91461 }, { lat: 10.50901, lng: -66.91001 });
    const b = routeCacheKey({ lat: 10.50614, lng: -66.91463 }, { lat: 10.50904, lng: -66.91003 });
    expect(a).toBe(b);
  });
});

describe('DrivingRouteService', () => {
  it('returns disabled without calling fetch when disabled', async () => {
    const fetchFn = vi.fn();
    const service = new DrivingRouteService({
      enabled: false,
      store: new InMemoryRouteCacheStore(),
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const res = await service.drivingRoute({ lat: 10.5, lng: -66.9 }, { lat: 10.51, lng: -66.91 });
    expect(res).toEqual({ route: null, cached: false, reason: 'disabled' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('uses OSRM as primary provider and caches nearby lookups', async () => {
    const store = new InMemoryRouteCacheStore();
    const fetchFn = vi.fn(async () => osrmResponse(1450.4, 240.2));
    const service = new DrivingRouteService({
      store,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => new Date('2026-12-04T12:00:00Z'),
    });

    const first = await service.drivingRoute({ lat: 10.50611, lng: -66.91461 }, { lat: 10.50901, lng: -66.91001 });
    expect(first).toEqual({
      route: { distanceMeters: 1450, durationSeconds: 240, coordinates: SAMPLE_COORDS },
      cached: false,
      provider: 'osrm',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://router.project-osrm.org/route/v1/driving/-66.91461,10.50611;-66.91001,10.50901?overview=full&geometries=geojson&steps=false',
    );

    // Nearby lookup hits cache without calling OSRM again
    const cached = await service.drivingRoute({ lat: 10.50614, lng: -66.91463 }, { lat: 10.50904, lng: -66.91003 });
    expect(cached.cached).toBe(true);
    expect(cached.route?.distanceMeters).toBe(1450);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('falls back to Valhalla when OSRM fails', async () => {
    const store = new InMemoryRouteCacheStore();
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('project-osrm.org')) return new Response('rate limited', { status: 429 });
      return valhallaResponse(1.62, 275.4);
    });
    const service = new DrivingRouteService({
      store,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const res = await service.drivingRoute({ lat: 10.5061, lng: -66.9146 }, { lat: 10.509, lng: -66.91 });
    expect(res.cached).toBe(false);
    expect(res.route?.distanceMeters).toBe(1620);
    expect(res.route?.durationSeconds).toBe(275);
    expect(res.route?.coordinates).toHaveLength(3);
    if ('provider' in res) expect(res.provider).toBe('valhalla');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('returns unavailable when both OSRM and Valhalla fail', async () => {
    const store = new InMemoryRouteCacheStore();
    const fetchFn = vi.fn(async () => new Response('down', { status: 503 }));
    const service = new DrivingRouteService({
      store,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const res = await service.drivingRoute({ lat: 10.5061, lng: -66.9146 }, { lat: 10.509, lng: -66.91 });
    expect(res).toEqual({ route: null, cached: false, reason: 'unavailable' });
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
    const fetchFn = vi.fn(async () => osrmResponse(800, 120));
    const app = await buildApp({
      users,
      companies,
      hub,
      tripService,
      authService: new AuthService(users),
      jwtSecret: '0123456789abcdef0123456789abcdef',
      routesService: new DrivingRouteService({ store, fetchFn: fetchFn as unknown as typeof fetch }),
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

    // Waiting passenger on an active pickup trip is allowed (reuses the same route cache).
    const companyId = ana.companies[0]!.id;
    await tripService.start(driver, companyId);
    await tripService.join(ana, companyId);
    const passengerOk = await app.inject({
      method: 'POST',
      url: '/routing/driving',
      headers: { authorization: `Bearer ${passengerToken}` },
      payload,
    });
    expect(passengerOk.statusCode).toBe(200);
    expect(passengerOk.json().cached).toBe(true);

    // Once confirmed (already picked up), the passenger can no longer request routes.
    await tripService.confirmStop(driver, companyId, ana.id);
    const confirmedForbidden = await app.inject({
      method: 'POST',
      url: '/routing/driving',
      headers: { authorization: `Bearer ${passengerToken}` },
      payload,
    });
    expect(confirmedForbidden.statusCode).toBe(403);

    await app.close();
  });
});
