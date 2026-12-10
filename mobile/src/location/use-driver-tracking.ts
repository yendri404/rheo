import { useCallback, useEffect, useState } from 'react';
import {
  startDriverTracking,
  stopDriverTracking,
  subscribeDriverTracking,
  type TrackingState,
} from './driver-tracking';

export type DriverTrackingResult = TrackingState & { retry: () => void };

const IDLE: TrackingState = { mode: null, issue: null, hint: null };

/**
 * Shares the driver's GPS only while `tripOpen`. Closing the trip or leaving the driver screen
 * (sign-out) stops it; locking the phone does not (on native). Subscribes to live status changes
 * so async web permission denials, approximate fixes, and GPS signal loss surface in the UI.
 */
export function useDriverTracking(tripOpen: boolean): DriverTrackingResult {
  const [state, setState] = useState<TrackingState>(IDLE);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    if (tripOpen) {
      // Invoke directly inside the user's tap gesture so iOS Safari can show the location prompt.
      startDriverTracking().catch(() => {
        setState({ mode: 'denied', issue: 'denied', hint: null });
      });
      return;
    }
    setAttempt((n) => n + 1);
  }, [tripOpen]);

  useEffect(() => {
    if (!tripOpen) {
      setState(IDLE);
      // Also cleans up tracking left running by an earlier session whose trip already ended.
      stopDriverTracking().catch(() => {});
      return;
    }
    let cancelled = false;
    const unsubscribe = subscribeDriverTracking((next) => {
      if (!cancelled) setState(next);
    });
    startDriverTracking().catch(() => {
      if (!cancelled) setState({ mode: 'denied', issue: 'denied', hint: null });
    });
    return () => {
      cancelled = true;
      unsubscribe();
      stopDriverTracking().catch(() => {});
    };
  }, [tripOpen, attempt]);

  return { ...state, retry };
}
