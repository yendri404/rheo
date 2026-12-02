import type { Route } from '../companies/company.ts';

export type LocalClock = { dateKey: string; timeKey: string };

/** Local calendar date (`YYYY-MM-DD`) and 24-hour time (`HH:MM`) for `now` in `timeZone`. */
export function localClock(now: Date, timeZone: string): LocalClock {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    timeKey: `${hour}:${get('minute')}`,
  };
}

/**
 * Resolves the route currently open for pre-start passenger opt-in, or `null`.
 * Picks the route with the latest `opensAt <= clock.timeKey` and returns `null` if that route
 * has already had a trip started at or after its `opensAt` today.
 */
export function resolveOpenRoute(
  routes: readonly Route[],
  clock: LocalClock,
  latestStartTimeByRoute: ReadonlyMap<string, string>,
): Route | null {
  let candidate: Route | null = null;
  for (const route of routes) {
    if (route.opensAt === null || route.opensAt > clock.timeKey) continue;
    if (!candidate || candidate.opensAt === null || route.opensAt >= candidate.opensAt) {
      candidate = route;
    }
  }
  if (!candidate || candidate.opensAt === null) return null;
  const latestStart = latestStartTimeByRoute.get(candidate.id);
  if (latestStart !== undefined && latestStart >= candidate.opensAt) return null;
  return candidate;
}
