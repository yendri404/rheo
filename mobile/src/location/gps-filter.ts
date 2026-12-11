import { distanceMeters, type LatLng } from '../map/proximity.ts';

export type GpsFix = LatLng & {
  heading: number | null;
  accuracy: number | null;
  speed?: number | null;
  at: number;
};

export type GpsFilterResult =
  | { action: 'accept'; fix: GpsFix }
  | { action: 'hold-stationary'; fix: GpsFix }
  | { action: 'reject-spike' };

export type GpsFixFilter = {
  push(fix: GpsFix): GpsFilterResult;
  reset(): void;
};

/** Upper bound on plausible vehicle speed (~162 km/h) before treating a jump as a GPS spike. */
export const MAX_PLAUSIBLE_SPEED_MPS = 45;
/** Minimum displacement to consider a fix an impossible-speed spike on short intervals. */
export const MIN_SPIKE_JUMP_METERS = 70;
/** Cap on accuracy-radius slack added to the plausible-displacement envelope. */
export const MAX_ACCURACY_SLACK_METERS = 60;
/** Two consecutive fixes within this radius confirm a genuine large jump (e.g. tunnel exit). */
export const CONFIRM_JUMP_RADIUS_METERS = 65;
export const CONFIRM_JUMP_WINDOW_MS = 12_000;
/** Accuracy threshold above which a sudden fallback after a good fix is treated as coarse regression. */
export const COARSE_REGRESSION_METERS = 100;
export const GOOD_FIX_ACCURACY_METERS = 60;
/** Allow coarse fallback recovery once the last good fix is older than this window. */
export const COARSE_RECOVERY_MS = 20_000;
/** Ignore sub-3.5 m jitter while parked unless accuracy improved meaningfully. */
export const STATIONARY_DEADBAND_METERS = 3.5;

/**
 * Stateful anti-teleport and stationary jitter filter for driver GPS fixes.
 * Pure TypeScript so it runs identically on web PWA, native, and `node --test`.
 */
export function createGpsFixFilter(): GpsFixFilter {
  let accepted: GpsFix | null = null;
  let pendingJump: GpsFix | null = null;

  return {
    reset() {
      accepted = null;
      pendingJump = null;
    },

    push(next: GpsFix): GpsFilterResult {
      if (!accepted) {
        accepted = next;
        pendingJump = null;
        return { action: 'accept', fix: next };
      }

      const dtMs = Math.max(0, next.at - accepted.at);
      const dtSec = Math.max(0.5, dtMs / 1_000);
      const dist = distanceMeters(accepted, next);
      const prevAcc = accepted.accuracy;
      const nextAcc = next.accuracy;

      // Reject sudden coarse cell/Wi-Fi fallback regressions right after an accurate GPS fix.
      if (
        prevAcc !== null &&
        prevAcc <= GOOD_FIX_ACCURACY_METERS &&
        nextAcc !== null &&
        nextAcc > Math.max(COARSE_REGRESSION_METERS, prevAcc * 3) &&
        dtMs < COARSE_RECOVERY_MS &&
        dist > Math.max(35, prevAcc)
      ) {
        pendingJump = null;
        return { action: 'reject-spike' };
      }

      // Reject single-fix impossible-speed spikes, but confirm real jumps (e.g. exiting a tunnel)
      // when a second fix arrives near the new location within the confirmation window.
      const accuracySlack = Math.min(MAX_ACCURACY_SLACK_METERS, ((prevAcc ?? 15) + (nextAcc ?? 15)) * 0.5);
      const maxAllowedDist = Math.max(MIN_SPIKE_JUMP_METERS, MAX_PLAUSIBLE_SPEED_MPS * dtSec + accuracySlack);
      if (dist > maxAllowedDist) {
        if (
          pendingJump !== null &&
          next.at >= pendingJump.at &&
          next.at - pendingJump.at <= CONFIRM_JUMP_WINDOW_MS &&
          distanceMeters(pendingJump, next) <= CONFIRM_JUMP_RADIUS_METERS
        ) {
          accepted = next;
          pendingJump = null;
          return { action: 'accept', fix: next };
        }
        pendingJump = next;
        return { action: 'reject-spike' };
      }

      pendingJump = null;

      // Suppress stationary micro-jitter unless accuracy improved significantly.
      if (dist < STATIONARY_DEADBAND_METERS) {
        const accuracyImproved = nextAcc !== null && (prevAcc === null || nextAcc < prevAcc * 0.6);
        if (!accuracyImproved) {
          accepted = {
            ...accepted,
            heading: next.heading ?? accepted.heading,
            speed: next.speed ?? accepted.speed ?? null,
            at: next.at,
          };
          return { action: 'hold-stationary', fix: accepted };
        }
      }

      accepted = next;
      return { action: 'accept', fix: next };
    },
  };
}
