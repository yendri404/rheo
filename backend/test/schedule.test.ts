import { describe, expect, it, vi } from 'vitest';
import type { Route } from '../src/companies/company.ts';
import { InMemoryCompanyRepository } from '../src/infrastructure/memory/in-memory-company-repository.ts';
import { RouteOpenScheduler } from '../src/trips/route-open-scheduler.ts';
import { localClock, resolveOpenRoute } from '../src/trips/schedule.ts';

const ROUTES: Route[] = [
  { id: 'r-manana', name: 'Mañana', kind: 'pickup', opensAt: '06:00' },
  { id: 'r-norte', name: 'Norte', kind: 'dropoff', opensAt: '16:45' },
  { id: 'r-sur', name: 'Sur', kind: 'dropoff', opensAt: '17:35' },
];

describe('localClock', () => {
  it('formats local date and 24-hour time in America/Caracas (UTC-4)', () => {
    expect(localClock(new Date('2026-12-02T04:00:00Z'), 'America/Caracas')).toEqual({
      dateKey: '2026-12-02',
      timeKey: '00:00',
    });
    expect(localClock(new Date('2026-12-02T09:59:00Z'), 'America/Caracas')).toEqual({
      dateKey: '2026-12-02',
      timeKey: '05:59',
    });
    expect(localClock(new Date('2026-12-02T10:00:00Z'), 'America/Caracas')).toEqual({
      dateKey: '2026-12-02',
      timeKey: '06:00',
    });
    expect(localClock(new Date('2026-12-02T20:45:00Z'), 'America/Caracas')).toEqual({
      dateKey: '2026-12-02',
      timeKey: '16:45',
    });
    expect(localClock(new Date('2026-12-02T21:35:00Z'), 'America/Caracas')).toEqual({
      dateKey: '2026-12-02',
      timeKey: '17:35',
    });
    expect(localClock(new Date('2026-12-03T03:59:00Z'), 'America/Caracas')).toEqual({
      dateKey: '2026-12-02',
      timeKey: '23:59',
    });
  });
});

describe('resolveOpenRoute', () => {
  it('opens Mañana at 06:00, Norte at 16:45, and Sur at 17:35 once each per day', () => {
    const day = '2026-12-02';
    const noneStarted = new Set<string>();

    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '05:59' }, noneStarted)).toBeNull();
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '06:00' }, noneStarted)?.id).toBe('r-manana');

    const afterManana = new Set(['r-manana']);
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '07:00' }, afterManana)).toBeNull();
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '16:44' }, afterManana)).toBeNull();
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '16:45' }, afterManana)?.id).toBe('r-norte');

    const afterNorte = new Set(['r-manana', 'r-norte']);
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '17:34' }, afterNorte)).toBeNull();
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '17:35' }, afterNorte)?.id).toBe('r-sur');

    // If Norte was skipped, Sur still opens at 17:35.
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '17:35' }, afterManana)?.id).toBe('r-sur');

    const afterAll = new Set(['r-manana', 'r-norte', 'r-sur']);
    expect(resolveOpenRoute(ROUTES, { dateKey: day, timeKey: '21:00' }, afterAll)).toBeNull();
  });

  it('never auto-opens routes without opensAt', () => {
    const manual: Route[] = [{ id: 'r1', name: 'Especial', kind: 'pickup', opensAt: null }];
    expect(resolveOpenRoute(manual, { dateKey: '2026-12-02', timeKey: '12:00' }, new Set())).toBeNull();
  });
});

describe('RouteOpenScheduler', () => {
  it('publishes only companies with a matching opensAt once per minute', async () => {
    const companies = new InMemoryCompanyRepository();
    const eureka = await companies.create('Eureka', [
      { name: 'Mañana', kind: 'pickup', opensAt: '06:00' },
      { name: 'Norte', kind: 'dropoff', opensAt: '16:45' },
      { name: 'Sur', kind: 'dropoff', opensAt: '17:35' },
    ]);
    await companies.create('Acme', [{ name: 'Centro', kind: 'pickup', opensAt: '08:00' }]);

    const publishState = vi.fn(async (_companyId: string) => {});
    const scheduler = new RouteOpenScheduler({ companies, tripService: { publishState }, timeZone: 'America/Caracas' });

    expect(await scheduler.tick(new Date('2026-12-02T09:59:00Z'))).toEqual([]);
    expect(publishState).not.toHaveBeenCalled();

    expect(await scheduler.tick(new Date('2026-12-02T10:00:05Z'))).toEqual([eureka.id]);
    expect(await scheduler.tick(new Date('2026-12-02T10:00:40Z'))).toEqual([]);
    expect(await scheduler.tick(new Date('2026-12-02T20:45:10Z'))).toEqual([eureka.id]);
    expect(await scheduler.tick(new Date('2026-12-02T21:35:10Z'))).toEqual([eureka.id]);
    expect(publishState).toHaveBeenCalledTimes(3);
  });
});
