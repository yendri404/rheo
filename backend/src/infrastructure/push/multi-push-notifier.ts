import { sendNotification, setVapidDetails, type PushSubscription } from 'web-push';
import type { TripNotifier } from '../../trips/ports.ts';
import { ExpoPushNotifier } from '../expo/expo-push-notifier.ts';

export const WEB_PUSH_PREFIX = 'webpush:';

export type NotificationPayload = {
  title: string;
  body: string;
  data?: Record<string, unknown>;
};

export type MultiPushOptions = {
  expoAccessToken?: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
  onWebPushError?: (error: unknown) => void;
};

/**
 * Dispatches notifications to both native Expo tokens and PWA Web Push subscriptions
 * (stored with the `webpush:` prefix in `users.push_token`).
 */
export class MultiPushNotifier implements TripNotifier {
  readonly #expo: ExpoPushNotifier;
  readonly #webPushEnabled: boolean;
  readonly #onWebPushError: (error: unknown) => void;

  constructor(options: MultiPushOptions = {}) {
    this.#expo = new ExpoPushNotifier({ accessToken: options.expoAccessToken });
    this.#onWebPushError = options.onWebPushError ?? (() => {});
    if (options.vapidPublicKey && options.vapidPrivateKey) {
      setVapidDetails(options.vapidSubject ?? 'mailto:admin@rheo.app', options.vapidPublicKey, options.vapidPrivateKey);
      this.#webPushEnabled = true;
    } else {
      this.#webPushEnabled = false;
    }
  }

  async tripStarted(routeName: string, pushTokens: string[]): Promise<void> {
    await this.send(pushTokens, {
      title: `Ruta ${routeName} iniciada`,
      body: 'El chofer comenzó la ruta. Abre la app si vas a usar el transporte.',
      data: { type: 'trip.started', route: routeName },
    });
  }

  async send(pushTokens: string[], payload: NotificationPayload): Promise<void> {
    const expoTokens: string[] = [];
    const webSubscriptions: PushSubscription[] = [];

    for (const token of pushTokens) {
      if (token.startsWith(WEB_PUSH_PREFIX)) {
        const parsed = parseWebSubscription(token);
        if (parsed) webSubscriptions.push(parsed);
      } else {
        expoTokens.push(token);
      }
    }

    const tasks: Promise<unknown>[] = [];
    if (expoTokens.length > 0) tasks.push(this.#expo.send(expoTokens, payload));
    if (this.#webPushEnabled && webSubscriptions.length > 0) {
      const body = JSON.stringify(payload);
      for (const subscription of webSubscriptions) {
        tasks.push(
          sendNotification(subscription, body).catch((error) => {
            // 404/410 means the browser revoked or expired the subscription; ignore cleanly.
            const status = (error as { statusCode?: number })?.statusCode;
            if (status !== 404 && status !== 410) this.#onWebPushError(error);
          }),
        );
      }
    }
    await Promise.all(tasks);
  }
}

function parseWebSubscription(token: string): PushSubscription | null {
  try {
    const raw = JSON.parse(token.slice(WEB_PUSH_PREFIX.length)) as Partial<PushSubscription>;
    if (typeof raw?.endpoint !== 'string' || !raw.keys?.p256dh || !raw.keys?.auth) return null;
    return raw as PushSubscription;
  } catch {
    return null;
  }
}
