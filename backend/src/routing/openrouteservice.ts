import { routeCacheKey, type LatLng } from './polyline.ts';
import type { DrivingRoute, RouteCacheStore } from './route-cache.ts';

/**
 * OpenRouteService Directions v2 client — supports BOTH:
 * - Self-hosted ORS (`ORS_BASE_URL`, e.g. `http://ors:8080/ors`): no API key required, unlimited quota.
 * - Hosted ORS cloud (`ORS_API_KEY`, default `https://api.openrouteservice.org`): hard daily cap (default 1,800/day).
 *
 * In both modes, routes are cached on a ~37 m spatial grid (L1 memory + Postgres) with in-flight deduplication.
 */
const HOSTED_ORS_BASE_URL = 'https://api.openrouteservice.org';
const DIRECTIONS_PATH = '/v2/directions/driving-car/geojson';
const SERVICE_NAME = 'openrouteservice';
const DEFAULT_HOSTED_DAILY_CAP = 1_800;
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_L1_ENTRIES = 500;

export type RouteLookupResult =
  | { route: DrivingRoute; cached: boolean }
  | { route: null; cached: false; reason: 'disabled' | 'quota_exceeded' | 'unavailable' };

export type OpenRouteServiceOptions = {
  /** Base URL for a self-hosted ORS instance (e.g. `http://ors:8080/ors`). When set, no API key is needed. */
  baseUrl?: string;
  /** API key for hosted `api.openrouteservice.org` (or an authenticated proxy). */
  apiKey?: string;
  store: RouteCacheStore;
  /** Max upstream requests per UTC day (`0` or `null` = unlimited, default for self-hosted). */
  dailyCap?: number | null;
  cacheTtlMs?: number;
  fetchFn?: typeof fetch;
  now?: () => Date;
  onError?: (error: unknown) => void;
};

type OrsGeoJsonResponse = {
  features?: Array<{
    properties?: {
      summary?: {
        distance?: number;
        duration?: number;
      };
    };
    geometry?: {
      type?: string;
      coordinates?: [number, number][];
    };
  }>;
};

function dayKeyUtc(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export class OpenRouteService {
  readonly #endpoint: string | undefined;
  readonly #apiKey: string | undefined;
  readonly #store: RouteCacheStore;
  readonly #dailyCap: number | null;
  readonly #cacheTtlMs: number;
  readonly #fetchFn: typeof fetch;
  readonly #now: () => Date;
  readonly #onError: ((error: unknown) => void) | undefined;

  /** Fast L1 in-memory cache so hot routes avoid even a DB roundtrip. */
  readonly #l1 = new Map<string, { route: DrivingRoute; expiresAtMs: number }>();
  /** Shares a single upstream request when identical quantized lookups arrive concurrently. */
  readonly #inFlight = new Map<string, Promise<RouteLookupResult>>();

  constructor(options: OpenRouteServiceOptions) {
    const customBase = options.baseUrl?.trim().replace(/\/+$/, '') || undefined;
    this.#apiKey = options.apiKey?.trim() || undefined;
    this.#endpoint = customBase
      ? `${customBase}${DIRECTIONS_PATH}`
      : this.#apiKey
        ? `${HOSTED_ORS_BASE_URL}${DIRECTIONS_PATH}`
        : undefined;
    this.#store = options.store;
    const resolvedCap = options.dailyCap === undefined ? (customBase ? 0 : DEFAULT_HOSTED_DAILY_CAP) : options.dailyCap;
    this.#dailyCap = resolvedCap && resolvedCap > 0 ? resolvedCap : null;
    this.#cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.#fetchFn = options.fetchFn ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#onError = options.onError;
  }

  get enabled(): boolean {
    return this.#endpoint !== undefined;
  }

  async drivingRoute(origin: LatLng, destination: LatLng): Promise<RouteLookupResult> {
    const key = routeCacheKey(origin, destination);
    const now = this.#now();

    const fromL1 = this.#getL1(key, now.getTime());
    if (fromL1) return { route: fromL1, cached: true };

    const fromStore = await this.#store.get(key, now);
    if (fromStore) {
      this.#setL1(key, fromStore, now.getTime() + this.#cacheTtlMs);
      return { route: fromStore, cached: true };
    }

    if (!this.#endpoint) return { route: null, cached: false, reason: 'disabled' };

    const existing = this.#inFlight.get(key);
    if (existing) return existing;

    const pending = this.#fetchAndCache(key, origin, destination).finally(() => {
      this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, pending);
    return pending;
  }

  async #fetchAndCache(key: string, origin: LatLng, destination: LatLng): Promise<RouteLookupResult> {
    if (this.#dailyCap !== null) {
      const day = dayKeyUtc(this.#now());
      const allowed = await this.#store.tryConsumeQuota(SERVICE_NAME, day, this.#dailyCap);
      if (!allowed) return { route: null, cached: false, reason: 'quota_exceeded' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.#fetchFn(this.#endpoint!, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, application/geo+json',
          ...(this.#apiKey ? { authorization: this.#apiKey } : {}),
        },
        body: JSON.stringify({
          // OpenRouteService expects [longitude, latitude] pairs.
          coordinates: [
            [origin.lng, origin.lat],
            [destination.lng, destination.lat],
          ],
          instructions: false,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        this.#onError?.(new Error(`OpenRouteService HTTP ${response.status}`));
        return { route: null, cached: false, reason: 'unavailable' };
      }

      const payload = (await response.json()) as OrsGeoJsonResponse;
      const feature = payload.features?.[0];
      const coordinates = feature?.geometry?.coordinates;
      const summary = feature?.properties?.summary;
      if (!coordinates || coordinates.length < 2) {
        return { route: null, cached: false, reason: 'unavailable' };
      }

      const route: DrivingRoute = {
        distanceMeters: Math.max(0, Math.round(summary?.distance ?? 0)),
        durationSeconds: Math.max(0, Math.round(summary?.duration ?? 0)),
        coordinates,
      };
      const expiresAt = new Date(this.#now().getTime() + this.#cacheTtlMs);
      this.#setL1(key, route, expiresAt.getTime());
      await this.#store.set(key, route, expiresAt);
      return { route, cached: false };
    } catch (error) {
      this.#onError?.(error);
      return { route: null, cached: false, reason: 'unavailable' };
    } finally {
      clearTimeout(timer);
    }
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
