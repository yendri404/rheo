import type { NotificationPayload } from '../infrastructure/push/multi-push-notifier.ts';
import type { UserRepository } from '../users/user.ts';

export const DEFAULT_REMINDER: NotificationPayload = {
  title: 'Recordatorio de transporte',
  body: '¡Buenos días! Abre la app de Rheo si vas a usar el transporte hoy.',
  data: { type: 'daily.reminder' },
};

/**
 * Pure check for whether the daily reminder should fire at `now` in `timeZone`.
 * Returns the local date key (`YYYY-MM-DD`) when it matches `targetTime` (`HH:MM`) and has not
 * fired yet on that date; otherwise returns `null`.
 */
export function shouldFireDailyReminder(
  now: Date,
  targetTime: string,
  timeZone: string,
  lastFiredDateKey: string | null,
): string | null {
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
  const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
  const timeKey = `${get('hour')}:${get('minute')}`;
  if (timeKey !== targetTime || dateKey === lastFiredDateKey) return null;
  return dateKey;
}

type Sender = { send(tokens: string[], payload: NotificationPayload): Promise<void> };

/** Sends a daily reminder push notification at `targetTime` (e.g. 06:30) in `timeZone`. */
export class DailyReminderScheduler {
  readonly #users: UserRepository;
  readonly #sender: Sender;
  readonly #targetTime: string;
  readonly #timeZone: string;
  readonly #payload: NotificationPayload;
  readonly #onError: (error: unknown) => void;
  #lastFiredDateKey: string | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(deps: {
    users: UserRepository;
    sender: Sender;
    targetTime?: string;
    timeZone?: string;
    payload?: NotificationPayload;
    onError?: (error: unknown) => void;
  }) {
    this.#users = deps.users;
    this.#sender = deps.sender;
    this.#targetTime = deps.targetTime ?? '06:30';
    this.#timeZone = deps.timeZone ?? 'America/Caracas';
    this.#payload = deps.payload ?? DEFAULT_REMINDER;
    this.#onError = deps.onError ?? (() => {});
  }

  start(checkIntervalMs = 30_000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      this.tick(new Date()).catch(this.#onError);
    }, checkIntervalMs);
    this.#timer.unref();
  }

  async tick(now: Date): Promise<boolean> {
    const dateKey = shouldFireDailyReminder(now, this.#targetTime, this.#timeZone, this.#lastFiredDateKey);
    if (!dateKey) return false;
    this.#lastFiredDateKey = dateKey;
    const tokens = await this.#users.allPushTokens();
    if (tokens.length > 0) await this.#sender.send(tokens, this.#payload);
    return true;
  }

  close(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
