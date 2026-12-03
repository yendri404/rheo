export type DrivingRoute = {
  distanceMeters: number;
  durationSeconds: number;
  /** GeoJSON `[lng, lat]` coordinate pairs along the road. */
  coordinates: [number, number][];
};

export interface RouteCacheStore {
  get(key: string, now: Date): Promise<DrivingRoute | null>;
  set(key: string, route: DrivingRoute, expiresAt: Date): Promise<void>;
  /**
   * Atomically checks `request_count < cap` for `(service, period)` and increments it by 1.
   * Returns `true` when quota was reserved, or `false` once the free-tier cap is reached.
   */
  tryConsumeQuota(service: string, period: string, cap: number): Promise<boolean>;
  getUsage(service: string, period: string): Promise<number>;
}

type MemoryEntry = { route: DrivingRoute; expiresAtMs: number };

/** In-memory cache + quota counter (used in unit tests and as a fallback). */
export class InMemoryRouteCacheStore implements RouteCacheStore {
  readonly #entries = new Map<string, MemoryEntry>();
  readonly #usage = new Map<string, number>();

  async get(key: string, now: Date): Promise<DrivingRoute | null> {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= now.getTime()) {
      this.#entries.delete(key);
      return null;
    }
    return entry.route;
  }

  async set(key: string, route: DrivingRoute, expiresAt: Date): Promise<void> {
    this.#entries.set(key, { route, expiresAtMs: expiresAt.getTime() });
  }

  async tryConsumeQuota(service: string, period: string, cap: number): Promise<boolean> {
    if (cap <= 0) return false;
    const usageKey = `${service}:${period}`;
    const current = this.#usage.get(usageKey) ?? 0;
    if (current >= cap) return false;
    this.#usage.set(usageKey, current + 1);
    return true;
  }

  async getUsage(service: string, period: string): Promise<number> {
    return this.#usage.get(`${service}:${period}`) ?? 0;
  }
}
