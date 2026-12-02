import type { CompanyRepository } from '../companies/company.ts';
import { localClock } from './schedule.ts';

type Publisher = { publishState(companyId: string): Promise<unknown> };

/**
 * Publishes live WebSocket trip state whenever a company has a route whose `opensAt` matches the
 * current local minute, so open clients see the opt-in UI right away. Sends NO notifications.
 */
export class RouteOpenScheduler {
  readonly #companies: CompanyRepository;
  readonly #tripService: Publisher;
  readonly #timeZone: string;
  readonly #onError: (error: unknown) => void;
  #lastMinuteKey: string | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(deps: {
    companies: CompanyRepository;
    tripService: Publisher;
    timeZone?: string;
    onError?: (error: unknown) => void;
  }) {
    this.#companies = deps.companies;
    this.#tripService = deps.tripService;
    this.#timeZone = deps.timeZone ?? 'America/Caracas';
    this.#onError = deps.onError ?? (() => {});
  }

  start(checkIntervalMs = 15_000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      this.tick(new Date()).catch(this.#onError);
    }, checkIntervalMs);
    this.#timer.unref();
  }

  async tick(now: Date): Promise<string[]> {
    const clock = localClock(now, this.#timeZone);
    const minuteKey = `${clock.dateKey} ${clock.timeKey}`;
    if (this.#lastMinuteKey === minuteKey) return [];
    this.#lastMinuteKey = minuteKey;

    const companies = await this.#companies.list();
    const published: string[] = [];
    for (const company of companies) {
      if (!company.routes.some((route) => route.opensAt === clock.timeKey)) continue;
      await this.#tripService.publishState(company.id);
      published.push(company.id);
    }
    return published;
  }

  close(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
