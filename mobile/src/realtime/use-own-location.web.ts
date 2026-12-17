import { useCallback, useEffect, useRef, useState } from 'react';
import { isCoarseAccuracy, isFreshFix, isValidCoordinate } from '../location/position-report';
import {
  detectWebLocationEnvironment,
  observeGeolocationPermission,
  queryGeolocationPermission,
  recoveryHintForIssue,
  type LocationIssue,
} from '../location/web-geolocation';
import type { LatLng } from '../map/proximity';
import type { OwnLocation } from './use-own-location';

const HIGH_ACCURACY_OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 5_000, timeout: 25_000 };
const LOW_ACCURACY_OPTIONS: PositionOptions = { enableHighAccuracy: false, maximumAge: 15_000, timeout: 20_000 };

/** Web version: browser Geolocation API with synchronous user-gesture retry, accuracy validation, and resume recovery. */
export function useOwnLocation(enabled: boolean): OwnLocation {
  const [position, setPosition] = useState<LatLng | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [issue, setIssue] = useState<LocationIssue>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [debugInfo, setDebugInfo] = useState<{
    browser: string;
    standalone: boolean;
    secure: boolean;
    inApp: boolean;
    perm: string;
    fixes: number;
    dropped: string | null;
    lastErr: string | null;
    mode: string;
  } | null>(null);
  // Runs `watchPosition` synchronously inside the user's tap gesture (required by iOS Safari after denial/Ask).
  const retrySyncRef = useRef<(() => void) | null>(null);

  const retry = useCallback(() => {
    setIssue(null);
    setHint(null);
    if (retrySyncRef.current) {
      retrySyncRef.current();
    } else {
      setAttempt((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      retrySyncRef.current = null;
      setPosition(null);
      setAccuracy(null);
      setIssue(null);
      setHint(null);
      setDebugInfo(null);
      return;
    }

    let disposed = false;
    const env = detectWebLocationEnvironment();
    setDebugInfo({
      browser: env.browser,
      standalone: env.standalone,
      secure: env.secureContext,
      inApp: env.inAppBrowser,
      perm: '...',
      fixes: 0,
      dropped: null,
      lastErr: null,
      mode: 'init',
    });
    void queryGeolocationPermission().then((state) => {
      if (!disposed) setDebugInfo((prev) => (prev ? { ...prev, perm: state ?? 'unsupported' } : prev));
    });
    if (!env.secureContext) {
      retrySyncRef.current = null;
      setPosition(null);
      setAccuracy(null);
      setIssue('insecure');
      setHint(recoveryHintForIssue('insecure', 'passenger', env));
      return () => {
        disposed = true;
      };
    }
    if (!env.supported) {
      retrySyncRef.current = null;
      setPosition(null);
      setAccuracy(null);
      setIssue('unsupported');
      setHint(recoveryHintForIssue('unsupported', 'passenger', env));
      return () => {
        disposed = true;
      };
    }

    let watchId: number | null = null;
    let fellBack = false;
    let hasPosition = false;

    const clearWatch = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
    };

    const onPosition = (pos: GeolocationPosition) => {
      if (disposed) return;
      const { coords } = pos;
      if (!isValidCoordinate(coords.latitude, coords.longitude)) {
        setDebugInfo((prev) =>
          prev ? { ...prev, dropped: `invalid(${coords.latitude},${coords.longitude})` } : prev,
        );
        return;
      }
      // Accept the first valid coordinate even if iOS/CoreLocation returned a cached stationary fix,
      // then enforce freshness on subsequent updates so stale fixes cannot overwrite a live position.
      if (hasPosition && !isFreshFix(pos.timestamp, Date.now())) {
        setDebugInfo((prev) =>
          prev ? { ...prev, dropped: `stale(age=${Date.now() - pos.timestamp}ms)` } : prev,
        );
        return;
      }

      hasPosition = true;
      const acc = typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) ? coords.accuracy : null;
      setDebugInfo((prev) =>
        prev
          ? {
              ...prev,
              fixes: prev.fixes + 1,
              dropped: null,
              lastErr: null,
            }
          : prev,
      );
      setPosition({ lat: coords.latitude, lng: coords.longitude });
      setAccuracy(acc);
      if (isCoarseAccuracy(acc)) {
        setIssue('approximate');
        setHint(recoveryHintForIssue('approximate', 'passenger', env));
      } else {
        setIssue(null);
        setHint(null);
      }
    };

    const startWatch = (highAccuracy: boolean) => {
      if (disposed) return;
      clearWatch();
      setDebugInfo((prev) => (prev ? { ...prev, mode: highAccuracy ? 'high' : 'low' } : prev));
      watchId = navigator.geolocation.watchPosition(
        onPosition,
        (error) => {
          if (disposed) return;
          setDebugInfo((prev) =>
            prev
              ? {
                  ...prev,
                  lastErr: `${highAccuracy ? 'H' : 'L'} code=${error.code} "${error.message || 'no-msg'}"`,
                }
              : prev,
          );
          if (error.code === error.PERMISSION_DENIED || error.code === 1) {
            clearWatch();
            hasPosition = false;
            setPosition(null);
            setAccuracy(null);
            const nextIssue: LocationIssue = env.inAppBrowser ? 'in-app-browser' : 'denied';
            setIssue(nextIssue);
            setHint(recoveryHintForIssue(nextIssue, 'passenger', env));
            return;
          }
          if (highAccuracy && !fellBack) {
            fellBack = true;
            startWatch(false);
            return;
          }
          if (!hasPosition) {
            setIssue('signal-lost');
            setHint(recoveryHintForIssue('signal-lost', 'passenger', env));
          }
        },
        highAccuracy ? HIGH_ACCURACY_OPTIONS : LOW_ACCURACY_OPTIONS,
      );
    };

    // Call `watchPosition` directly instead of gating on `navigator.permissions.query()`:
    // iOS Safari / WebKit can report a stale `'denied'` state even after the user grants permission.
    startWatch(true);

    // Browsers pause or zombie `watchPosition` in the background/BFCache.
    // Restart the watch on return (upgrading back to high accuracy) so the passenger's pin stays live.
    const handleResume = () => {
      if (disposed) return;
      fellBack = false;
      setIssue((prev) => (prev === 'denied' || prev === 'signal-lost' ? null : prev));
      setHint((prev) => (prev ? null : prev));
      startWatch(true);
    };
    const requestOnGesture = () => {
      if (disposed) return;
      fellBack = false;
      clearWatch();
      setIssue((prev) => (prev === 'denied' || prev === 'signal-lost' ? null : prev));
      setHint((prev) => (prev ? null : prev));
      setDebugInfo((prev) => (prev ? { ...prev, mode: 'gesture-get', lastErr: null } : prev));
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          onPosition(pos);
          startWatch(true);
        },
        (error) => {
          if (disposed) return;
          setDebugInfo((prev) =>
            prev
              ? {
                  ...prev,
                  lastErr: `G code=${error.code} "${error.message || 'no-msg'}"`,
                }
              : prev,
          );
          if (error.code === error.PERMISSION_DENIED || error.code === 1) {
            hasPosition = false;
            setPosition(null);
            setAccuracy(null);
            const nextIssue: LocationIssue = env.inAppBrowser ? 'in-app-browser' : 'denied';
            setIssue(nextIssue);
            setHint(recoveryHintForIssue(nextIssue, 'passenger', env));
            return;
          }
          startWatch(false);
        },
        HIGH_ACCURACY_OPTIONS,
      );
    };
    retrySyncRef.current = requestOnGesture;

    const unobservePermission = observeGeolocationPermission((state) => {
      setDebugInfo((prev) => (prev ? { ...prev, perm: state } : prev));
      if (state !== 'denied') handleResume();
    });
    const onVisibility = () => {
      if (document.visibilityState === 'visible') handleResume();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) handleResume();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);

    return () => {
      disposed = true;
      retrySyncRef.current = null;
      clearWatch();
      unobservePermission();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [enabled, attempt]);

  const denied = issue === 'denied' || issue === 'insecure' || issue === 'unsupported' || issue === 'in-app-browser';
  const debug = debugInfo
    ? [
        `[GPS DEBUG v7] ${debugInfo.browser}${debugInfo.standalone ? ' PWA' : ' tab'}${debugInfo.inApp ? ' IN-APP' : ''}`,
        `https=${debugInfo.secure} perm=${debugInfo.perm} mode=${debugInfo.mode} issue=${issue ?? 'ok'}`,
        position
          ? `pos=${position.lat.toFixed(5)},${position.lng.toFixed(5)} ±${accuracy != null ? Math.round(accuracy) : '?'}m (fixes=${debugInfo.fixes})`
          : `pos=null (fixes=${debugInfo.fixes})`,
        debugInfo.lastErr ? `err=${debugInfo.lastErr}` : null,
        debugInfo.dropped ? `drop=${debugInfo.dropped}` : null,
      ]
        .filter(Boolean)
        .join('\n')
    : null;
  return { position, accuracy, denied, issue, hint, retry, debug };
}
