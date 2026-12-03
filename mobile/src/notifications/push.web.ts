import { fetchVapidPublicKey } from '../api/client';

const WEB_PUSH_PREFIX = 'webpush:';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

/**
 * Web/PWA push registration using the Service Worker PushManager (VAPID).
 * Only subscribes when notification permission is already granted (browsers require a user tap
 * to ask for permission; see `prepareLocalNotifications`).
 */
export async function registerForPushNotifications(): Promise<string | null> {
  if (
    typeof window === 'undefined' ||
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return null;
  }

  const { publicKey } = await fetchVapidPublicKey().catch(() => ({ publicKey: null }));
  if (!publicKey) return null;

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  return `${WEB_PUSH_PREFIX}${JSON.stringify(subscription.toJSON())}`;
}
