/**
 * Cross-browser / cross-OS geolocation environment helpers (pure TypeScript, no Expo imports).
 * Handles secure-context checks, in-app WebView detection, OS/browser recovery hints,
 * safe `navigator.permissions` queries, and Screen Wake Lock management.
 */

export type LocationIssue =
  | 'denied'
  | 'insecure'
  | 'unsupported'
  | 'in-app-browser'
  | 'signal-lost'
  | 'approximate'
  | null;

export type BrowserEnv = 'ios-safari' | 'ios-other' | 'android-chrome' | 'android-other' | 'desktop';

export type WebLocationEnv = {
  secureContext: boolean;
  supported: boolean;
  inAppBrowser: boolean;
  standalone: boolean;
  browser: BrowserEnv;
};

const IN_APP_UA = /FBAN|FBAV|Instagram|Line\/|Snapchat|TikTok|Musical_ly|BytedanceWebview|Twitter|MicroMessenger/i;

export function detectWebLocationEnvironment(
  win: { isSecureContext?: boolean; matchMedia?: (query: string) => { matches?: boolean } } | undefined = typeof window !==
  'undefined'
    ? window
    : undefined,
  nav: { geolocation?: unknown; userAgent?: string; standalone?: boolean } | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as { geolocation?: unknown; userAgent?: string; standalone?: boolean })
    : undefined,
): WebLocationEnv {
  const ua = nav?.userAgent ?? '';
  const secureContext = win?.isSecureContext !== false;
  const supported = Boolean(nav && 'geolocation' in nav && nav.geolocation);
  const inAppBrowser = IN_APP_UA.test(ua);
  const standalone =
    nav?.standalone === true || Boolean(win?.matchMedia?.('(display-mode: standalone)')?.matches);

  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);

  let browser: BrowserEnv = 'desktop';
  if (isIOS) {
    const isThirdPartyIOS = /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
    browser = isThirdPartyIOS ? 'ios-other' : 'ios-safari';
  } else if (isAndroid) {
    const isChrome = /Chrome\//i.test(ua) && !/SamsungBrowser|EdgA|OPR|Firefox/i.test(ua);
    browser = isChrome ? 'android-chrome' : 'android-other';
  }

  return { secureContext, supported, inAppBrowser, standalone, browser };
}

/**
 * Concise, actionable Spanish recovery message tailored to the user's browser and OS.
 * Returns `null` when there is no issue.
 */
export function recoveryHintForIssue(
  issue: LocationIssue,
  role: 'driver' | 'passenger',
  env: WebLocationEnv = detectWebLocationEnvironment(),
): string | null {
  if (!issue) return null;
  if (issue === 'insecure') {
    return 'La ubicación requiere abrir la app con HTTPS seguro.';
  }
  if (issue === 'unsupported') {
    return 'Este navegador no soporta ubicación GPS. Abre la app en Chrome o Safari.';
  }
  if (issue === 'in-app-browser') {
    return 'Abre este enlace en Safari o Chrome (no dentro de la app) para activar la ubicación.';
  }
  if (issue === 'signal-lost') {
    return role === 'driver'
      ? 'Sin señal GPS. Verifica que la ubicación del teléfono esté activada.'
      : 'Sin señal GPS. Verifica que la ubicación del teléfono esté activada.';
  }
  if (issue === 'approximate') {
    return 'Ubicación aproximada detectada. Activa "Ubicación precisa" en los ajustes del navegador para mejor precisión.';
  }

  // issue === 'denied'
  const purpose =
    role === 'driver'
      ? 'Activa la ubicación para compartir tu ruta.'
      : 'Activa tu ubicación para saber cuándo está cerca el chofer.';
  switch (env.browser) {
    case 'ios-safari':
      if (env.standalone) {
        return `${purpose} En iPhone: Ajustes → Privacidad y seguridad → Localización → Sitios web de Safari → Al usar la app.`;
      }
      return `${purpose} En Safari: toca el ícono a la izquierda de la barra (o "aA") → Configuración del sitio web → Ubicación → Permitir. Si sigue bloqueado: Ajustes → Privacidad y seguridad → Localización → Sitios web de Safari → Al usar la app.`;
    case 'ios-other':
      return `${purpose} En iPhone: Ajustes → selecciona tu navegador → Ubicación → Al usar la app.`;
    case 'android-chrome':
      return `${purpose} En Chrome: toca el ícono a la izquierda de la dirección → Permisos → Ubicación → Permitir.`;
    case 'android-other':
      return `${purpose} Revisa los permisos de ubicación del navegador y que el GPS del teléfono esté encendido.`;
    default:
      return `${purpose} Permite el acceso a la ubicación en el candado de la barra del navegador.`;
  }
}

export type PermissionQueryResult = 'granted' | 'denied' | 'prompt' | null;

type PermissionStatusLike = {
  state?: string;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
};

type NavigatorWithPermissions = {
  permissions?: {
    query?: (desc: { name: 'geolocation' }) => Promise<PermissionStatusLike>;
  };
};

/**
 * Safely queries `navigator.permissions.query({ name: 'geolocation' })`.
 * Returns `null` when unsupported (e.g. Safari < 16) or when the browser throws.
 * NOTE: Never use `'denied'` from this API to skip calling `watchPosition`/`getCurrentPosition`,
 * because iOS Safari / WebKit can report a stale `'denied'` state after the user grants permission.
 */
export async function queryGeolocationPermission(
  nav: NavigatorWithPermissions | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as NavigatorWithPermissions)
    : undefined,
): Promise<PermissionQueryResult> {
  try {
    const query = nav?.permissions?.query;
    if (typeof query !== 'function') return null;
    const status = await query.call(nav!.permissions, { name: 'geolocation' });
    if (status?.state === 'granted' || status?.state === 'denied' || status?.state === 'prompt') {
      return status.state;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Subscribes to geolocation permission changes so granting permission in the browser's site
 * settings recovers automatically without requiring a page reload. Returns an unsubscribe callback.
 */
export function observeGeolocationPermission(
  onChange: (state: Exclude<PermissionQueryResult, null>) => void,
  nav: NavigatorWithPermissions | undefined = typeof navigator !== 'undefined'
    ? (navigator as unknown as NavigatorWithPermissions)
    : undefined,
): () => void {
  let disposed = false;
  let statusRef: PermissionStatusLike | null = null;
  const handleChange = () => {
    if (disposed) return;
    const state = statusRef?.state;
    if (state === 'granted' || state === 'denied' || state === 'prompt') {
      onChange(state);
    }
  };

  try {
    const query = nav?.permissions?.query;
    if (typeof query === 'function') {
      void query
        .call(nav!.permissions, { name: 'geolocation' })
        .then((status) => {
          if (disposed || !status || typeof status.addEventListener !== 'function') return;
          statusRef = status;
          status.addEventListener('change', handleChange);
        })
        .catch(() => {});
    }
  } catch {
    // Permissions API unavailable; ignore.
  }

  return () => {
    disposed = true;
    statusRef?.removeEventListener?.('change', handleChange);
    statusRef = null;
  };
}

export type WakeLockHandle = { release: () => void };

type WakeLockSentinelLike = {
  released?: boolean;
  release: () => Promise<void>;
};

type NavigatorWithWakeLock = {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
};

/**
 * Keeps the mobile screen awake while the driver is actively sharing GPS on web.
 * Silently no-ops on browsers that don't support Wake Lock (e.g. iOS PWA < 18.4, older Android).
 */
export async function acquireScreenWakeLock(
  nav: NavigatorWithWakeLock | undefined = typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithWakeLock) : undefined,
): Promise<WakeLockHandle> {
  let sentinel: WakeLockSentinelLike | null = null;
  try {
    if (nav?.wakeLock && typeof nav.wakeLock.request === 'function') {
      sentinel = await nav.wakeLock.request('screen');
    }
  } catch {
    sentinel = null;
  }
  return {
    release: () => {
      if (!sentinel || sentinel.released) return;
      sentinel.release().catch(() => {});
      sentinel = null;
    },
  };
}
