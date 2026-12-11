// Pure countdown rules for the passenger's next-pickup ETA (no React, no platform APIs, no relative imports)
// so they can be unit-tested directly with `node --test`.

/** Re-sync an active local countdown if the server ETA drifts by more than this many seconds. */
export const ETA_DRIFT_SYNC_SECONDS = 30;
/** Turn the banner yellow (together with `proximity.near`) at or below this remaining time. */
export const ETA_WARNING_SECONDS = 60;
/** Fresh ETAs at or below this threshold after reaching 00:00 show the arriving state instead of looping. */
export const ETA_ARRIVING_SECONDS = 10;
/** Minimum interval between client `request-eta` refreshes once the countdown reaches 00:00. */
export const ETA_REFRESH_COOLDOWN_MS = 15_000;

export type ServerEtaUpdate = {
  etaSeconds: number | null;
  measuredAt: number;
  seq: number;
};

export type PickupEtaState = {
  targetTimeMs: number | null;
  arriving: boolean;
  refreshing: boolean;
  lastRequestedAtMs: number | null;
  lastSeq: number;
};

export type PickupEtaMode = 'none' | 'counting' | 'refreshing' | 'arriving';

export type PickupEtaView = {
  mode: PickupEtaMode;
  remainingSeconds: number | null;
  warnYellow: boolean;
  shouldRequestEta: boolean;
};

export const INITIAL_PICKUP_ETA: PickupEtaState = {
  targetTimeMs: null,
  arriving: false,
  refreshing: false,
  lastRequestedAtMs: null,
  lastSeq: 0,
};

/** Formats a countdown in `MM:SS` (or `H:MM:SS` when >= 1 hour). */
export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

/** Applies a server ETA snapshot (anchored with `measuredAt`) to the local countdown state. */
export function applyServerEta(
  state: PickupEtaState,
  update: ServerEtaUpdate | null,
  nowMs: number,
): PickupEtaState {
  if (update === null) return INITIAL_PICKUP_ETA;
  if (update.seq === state.lastSeq) return state;
  if (update.etaSeconds === null) {
    return { ...state, refreshing: false, lastSeq: update.seq };
  }

  const adjustedSec = Math.max(
    0,
    Math.round(update.etaSeconds - Math.max(0, nowMs - update.measuredAt) / 1000),
  );

  if (
    state.refreshing ||
    state.arriving ||
    (state.targetTimeMs !== null && state.targetTimeMs <= nowMs)
  ) {
    if (adjustedSec <= ETA_ARRIVING_SECONDS) {
      return {
        ...state,
        targetTimeMs: nowMs,
        arriving: true,
        refreshing: false,
        lastSeq: update.seq,
      };
    }
    return {
      ...state,
      targetTimeMs: nowMs + adjustedSec * 1000,
      arriving: false,
      refreshing: false,
      lastSeq: update.seq,
    };
  }

  if (state.targetTimeMs === null) {
    return {
      ...state,
      targetTimeMs: nowMs + adjustedSec * 1000,
      arriving: adjustedSec === 0,
      refreshing: false,
      lastSeq: update.seq,
    };
  }

  const currentSec = Math.max(0, Math.ceil((state.targetTimeMs - nowMs) / 1000));
  if (Math.abs(adjustedSec - currentSec) > ETA_DRIFT_SYNC_SECONDS) {
    return {
      ...state,
      targetTimeMs: nowMs + adjustedSec * 1000,
      arriving: adjustedSec === 0,
      refreshing: false,
      lastSeq: update.seq,
    };
  }

  return { ...state, refreshing: false, lastSeq: update.seq };
}

/** Records that the client just sent a `request-eta` refresh at `nowMs`. */
export function markEtaRequested(state: PickupEtaState, nowMs: number): PickupEtaState {
  return { ...state, refreshing: true, lastRequestedAtMs: nowMs };
}

/** Evaluates what the banner should render and whether it should request a fresh ETA. */
export function evaluatePickupEta(
  state: PickupEtaState,
  nowMs: number,
  near: boolean,
  stale: boolean,
): PickupEtaView {
  if (stale || state.targetTimeMs === null) {
    return { mode: 'none', remainingSeconds: null, warnYellow: false, shouldRequestEta: false };
  }

  const remainingSeconds = Math.max(0, Math.ceil((state.targetTimeMs - nowMs) / 1000));
  const warnYellow = near && remainingSeconds <= ETA_WARNING_SECONDS;
  const cooldownElapsed =
    state.lastRequestedAtMs === null || nowMs - state.lastRequestedAtMs >= ETA_REFRESH_COOLDOWN_MS;
  const shouldRequestEta = remainingSeconds === 0 && cooldownElapsed;

  const mode: PickupEtaMode =
    remainingSeconds > 0
      ? 'counting'
      : state.arriving
        ? 'arriving'
        : state.refreshing
          ? 'refreshing'
          : 'counting';

  return { mode, remainingSeconds, warnYellow, shouldRequestEta };
}
