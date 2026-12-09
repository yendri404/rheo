import { decodePolyline, routeCacheKey, type LatLng } from './polyline.ts';
import type { DrivingRoute, RouteCacheStore } from './route-cache.ts';

/**
 * Free, zero-API-key driving routes backed by OpenStreetMap:
 * 1. Primary: OSRM public server (`https://router.project-osrm.org`) — GeoJSON response directly.
 * 2. Fallback: Valhalla public server (`https://valhalla1.openstreetmap.de/route`) — Polyline6 response.
 *
 * Protected by L1 memory cache, persistent Postgres cache (~37 m spatial grid), and in-flight
 * deduplication so live trips generate very few upstream calls.
 */
const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org';
const DEFAULT_VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const REQUEST_TIMEOUT_MS = 4_500;
/** If OSRM hasn't answered within this window, launch Valhalla in parallel and take the fastest reply. */
const HEDGE_DELAY_MS = 1_500;
const MAX_L1_ENTRIES = 500;
const USER_AGENT = 'Rheo/1.0 (https://rheo.app)';

export type RouteLookupResult =
  | { route: DrivingRoute; cached: boolean; provider?: 'osrm' | 'valhalla' }
  | { route: null; cached: false; reason: 'disabled' | 'unavailable' };

export type DrivingRouteServiceOptions = {
  enabled?: boolean;
  osrmBaseUrl?: string;
  valhallaUrl?: string;
  store: RouteCacheStore;
  cacheTtlMs?: number;
  fetchFn?: typeof fetch;
  now?: () => Date;
  onError?: (error: unknown) => void;
};

type OsrmResponse = {
  code?: string;
  routes?: Array<{
    distance?: number;
    duration?: number;
    geometry?: {
      type?: string;
      coordinates?: [number, number][];
    };
  }>;
};

type ValhallaResponse = {
  trip?: {
    summary?: {
      /** Distance in kilometers when `units: 'kilometers'` is requested. */
      length?: number;
      /** Duration in seconds. */
      time?: number;
    };
    legs?: Array<{
      shape?: string;
    }>;
  };
};

export class DrivingRouteService {
  readonly #enabled: boolean;
  readonly #osrmBaseUrl: string;
  readonly #valhallaUrl: string | undefined;
  readonly #store: RouteCacheStore;
  readonly #cacheTtlMs: number;
  readonly #fetchFn: typeof fetch;
  readonly #now: () => Date;
  readonly #onError: ((error: unknown) => void) | undefined;

  /** Fast L1 in-memory cache so hot routes avoid even a DB roundtrip. */
  readonly #l1 = new Map<string, { route: DrivingRoute; expiresAtMs: number }>();
  /** Shares a single upstream request when identical quantized lookups arrive concurrently. */
  readonly #inFlight = new Map<string, Promise<RouteLookupResult>>();

  constructor(options: DrivingRouteServiceOptions) {
    this.#enabled = options.enabled ?? true;
    this.#osrmBaseUrl = (options.osrmBaseUrl?.trim() || DEFAULT_OSRM_BASE_URL).replace(/\/+$/, '');
    this.#valhallaUrl = options.valhallaUrl === '' ? undefined : options.valhallaUrl?.trim() || DEFAULT_VALHALLA_URL;
    this.#store = options.store;
    this.#cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.#fetchFn = options.fetchFn ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#onError = options.onError;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  async drivingRoute(origin: LatLng, destination: LatLng): Promise<RouteLookupResult> {
    if (!this.#enabled) return { route: null, cached: false, reason: 'disabled' };

    const key = routeCacheKey(origin, destination);
    const now = this.#now();

    const fromL1 = this.#getL1(key, now.getTime());
    if (fromL1) return { route: fromL1, cached: true };

    const fromStore = await this.#store.get(key, now);
    if (fromStore) {
      this.#setL1(key, fromStore, now.getTime() + this.#cacheTtlMs);
      return { route: fromStore, cached: true };
    }

    const existing = this.#inFlight.get(key);
    if (existing) return existing;

    const pending = this.#fetchWithFallback(key, origin, destination).finally(() => {
      this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, pending);
    return pending;
  }

  async #fetchWithFallback(key: string, origin: LatLng, destination: LatLng): Promise<RouteLookupResult> {
    if (!this.#valhallaUrl) {
      const osrm = await this.#fetchOsrm(origin, destination);
      if (osrm) {
        await this.#cache(key, osrm);
        return { route: osrm, cached: false, provider: 'osrm' };
      }
      return { route: null, cached: false, reason: 'unavailable' };
    }

    const osrmController = new AbortController();
    const valhallaController = new AbortController();

    const winner = await new Promise<{ route: DrivingRoute; provider: 'osrm' | 'valhalla' } | null>((resolve) => {
      let settled = false;
      let valhallaStarted = false;
      let osrmDone = false;
      let valhallaDone = false;

      const finish = (result: { route: DrivingRoute; provider: 'osrm' | 'valhalla' } | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(hedgeTimer);
        if (result?.provider === 'osrm') valhallaController.abort();
        else if (result?.provider === 'valhalla') osrmController.abort();
        resolve(result);
      };

      const startValhalla = () => {
        if (valhallaStarted || settled) return;
        valhallaStarted = true;
        this.#fetchValhalla(origin, destination, valhallaController).then((route) => {
          valhallaDone = true;
          if (route) finish({ route, provider: 'valhalla' });
          else if (osrmDone) finish(null);
        });
      };

      const hedgeTimer = setTimeout(startValhalla, HEDGE_DELAY_MS);
      hedgeTimer.unref?.();

      this.#fetchOsrm(origin, destination, osrmController).then((route) => {
        osrmDone = true;
        if (route) {
          finish({ route, provider: 'osrm' });
          return;
        }
        clearTimeout(hedgeTimer);
        if (!valhallaStarted) startValhalla();
        else if (valhallaDone) finish(null);
      });
    });

    if (winner) {
      await this.#cache(key, winner.route);
      return { route: winner.route, cached: false, provider: winner.provider };
    }

    return { route: null, cached: false, reason: 'unavailable' };
  }

  async #fetchOsrm(
    origin: LatLng,
    destination: LatLng,
    controller = new AbortController(),
  ): Promise<DrivingRoute | null> {
    const url =
      `${this.#osrmBaseUrl}/route/v1/driving/` +
      `${origin.lng},${origin.lat};${destination.lng},${destination.lat}` +
      '?overview=full&geometries=geojson&steps=false';
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.#fetchFn(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': USER_AGENT },
        signal: controller.signal,
      });
      if (!response.ok) {
        this.#onError?.(new Error(`OSRM HTTP ${response.status}`));
        return null;
      }
      const payload = (await response.json()) as OsrmResponse;
      const first = payload.routes?.[0];
      const coordinates = first?.geometry?.coordinates;
      if (payload.code !== 'Ok' || !first || !coordinates || coordinates.length < 2) return null;
      return {
        distanceMeters: Math.max(0, Math.round(first.distance ?? 0)),
        durationSeconds: Math.max(0, Math.round(first.duration ?? 0)),
        coordinates,
      };
    } catch (error) {
      this.#onError?.(error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async #fetchValhalla(
    origin: LatLng,
    destination: LatLng,
    controller = new AbortController(),
  ): Promise<DrivingRoute | null> {
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.#fetchFn(this.#valhallaUrl!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify({
          locations: [
            { lat: origin.lat, lon: origin.lng },
            { lat: destination.lat, lon: destination.lng },
          ],
          costing: 'auto',
          units: 'kilometers',
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        this.#onError?.(new Error(`Valhalla HTTP ${response.status}`));
        return null;
      }
      const payload = (await response.json()) as ValhallaResponse;
      const shape = payload.trip?.legs?.[0]?.shape;
      const summary = payload.trip?.summary;
      if (!shape || !summary) return null;
      // Valhalla encodes route geometries with 6 digits of precision (polyline6).
      const coordinates = decodePolyline(shape, 1e6);
      if (coordinates.length < 2) return null;
      return {
        distanceMeters: Math.max(0, Math.round((summary.length ?? 0) * 1000)),
        durationSeconds: Math.max(0, Math.round(summary.time ?? 0)),
        coordinates,
      };
    } catch (error) {
      this.#onError?.(error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async #cache(key: string, route: DrivingRoute): Promise<void> {
    const expiresAt = new Date(this.#now().getTime() + this.#cacheTtlMs);
    this.#setL1(key, route, expiresAt.getTime());
    await this.#store.set(key, route, expiresAt);
  }

  #getL1(key: string, nowMs: number): DrivingRoute | null {
    const entry = this.#l1.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= nowMs) {
      this.#l1.delete(key);
      return null;
    }
    return entry.route;
  }

  #setL1(key: string, route: DrivingRoute, expiresAtMs: number): void {
    if (this.#l1.size >= MAX_L1_ENTRIES) {
      const oldest = this.#l1.keys().next().value;
      if (oldest !== undefined) this.#l1.delete(oldest);
    }
    this.#l1.set(key, { route, expiresAtMs });
  }
}
