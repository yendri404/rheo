export type DrivingRoute = {
  distanceMeters: number;
  durationSeconds: number;
  /** GeoJSON `[lng, lat]` coordinate pairs along the road. */
  coordinates: [number, number][];
};

export interface RouteCacheStore {
  get(key: string, now: Date): Promise<DrivingRoute | null>;
  set(key: string, route: DrivingRoute, expiresAt: Date): Promise<void>;
}

type MemoryEntry = { route: DrivingRoute; expiresAtMs: number };

/** In-memory route cache (used in unit tests and as a fallback). */
export class InMemoryRouteCacheStore implements RouteCacheStore {
  readonly #entries = new Map<string, MemoryEntry>();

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
}
