import type { Sql } from 'postgres';
import type { DrivingRoute, RouteCacheStore } from '../../routing/route-cache.ts';

type CacheRow = {
  distance_meters: number;
  duration_seconds: number;
  coordinates: [number, number][] | string;
};

/**
 * Persistent Postgres backing for route caching and monthly Google Routes API usage.
 * Keeps the free-tier monthly counter intact across restarts and shares cached routes across trips.
 */
export class PostgresRouteCacheStore implements RouteCacheStore {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
  }

  async get(key: string, now: Date): Promise<DrivingRoute | null> {
    const rows = await this.#sql<CacheRow[]>`
      SELECT distance_meters, duration_seconds, coordinates
      FROM driving_route_cache
      WHERE cache_key = ${key} AND expires_at > ${now}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    const coordinates =
      typeof row.coordinates === 'string' ? (JSON.parse(row.coordinates) as [number, number][]) : row.coordinates;
    return {
      distanceMeters: row.distance_meters,
      durationSeconds: row.duration_seconds,
      coordinates,
    };
  }

  async set(key: string, route: DrivingRoute, expiresAt: Date): Promise<void> {
    await this.#sql`
      INSERT INTO driving_route_cache (cache_key, distance_meters, duration_seconds, coordinates, expires_at)
      VALUES (${key}, ${route.distanceMeters}, ${route.durationSeconds}, ${JSON.stringify(route.coordinates)}::jsonb, ${expiresAt})
      ON CONFLICT (cache_key) DO UPDATE SET
        distance_meters = EXCLUDED.distance_meters,
        duration_seconds = EXCLUDED.duration_seconds,
        coordinates = EXCLUDED.coordinates,
        expires_at = EXCLUDED.expires_at,
        created_at = now()
    `;
  }

  async tryConsumeQuota(service: string, period: string, cap: number): Promise<boolean> {
    if (cap <= 0) return false;
    const rows = await this.#sql<{ request_count: number }[]>`
      INSERT INTO api_quota_usage (service, period, request_count)
      VALUES (${service}, ${period}, 1)
      ON CONFLICT (service, period) DO UPDATE
        SET request_count = api_quota_usage.request_count + 1
        WHERE api_quota_usage.request_count < ${cap}
      RETURNING request_count
    `;
    return rows.length > 0;
  }

  async getUsage(service: string, period: string): Promise<number> {
    const rows = await this.#sql<{ request_count: number }[]>`
      SELECT request_count
      FROM api_quota_usage
      WHERE service = ${service} AND period = ${period}
      LIMIT 1
    `;
    return rows[0]?.request_count ?? 0;
  }
}
