import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyServerEta,
  ETA_REFRESH_COOLDOWN_MS,
  evaluatePickupEta,
  formatCountdown,
  INITIAL_PICKUP_ETA,
  markEtaRequested,
} from './pickup-eta.ts';

describe('formatCountdown', () => {
  it('formats seconds as MM:SS and H:MM:SS with zero clamping', () => {
    assert.equal(formatCountdown(-5), '00:00');
    assert.equal(formatCountdown(0), '00:00');
    assert.equal(formatCountdown(5), '00:05');
    assert.equal(formatCountdown(60), '01:00');
    assert.equal(formatCountdown(272), '04:32');
    assert.equal(formatCountdown(3661), '1:01:01');
  });
});

describe('pickup ETA state machine', () => {
  it('anchors initial ETA using measuredAt age adjustment', () => {
    const t0 = 100_000;
    const state = applyServerEta(
      INITIAL_PICKUP_ETA,
      { etaSeconds: 120, measuredAt: t0 - 15_000, seq: 1 },
      t0,
    );
    const view = evaluatePickupEta(state, t0, false, false);
    assert.equal(view.mode, 'counting');
    assert.equal(view.remainingSeconds, 105);
    assert.equal(view.warnYellow, false);
    assert.equal(view.shouldRequestEta, false);
  });

  it('ignores small drift (<= 30 s) and re-anchors on large drift (> 30 s)', () => {
    const t0 = 100_000;
    let state = applyServerEta(INITIAL_PICKUP_ETA, { etaSeconds: 200, measuredAt: t0, seq: 1 }, t0);

    // 10 s later, local remaining is 190 s; server says 175 s (diff 15 <= 30) -> ignored.
    const t1 = t0 + 10_000;
    state = applyServerEta(state, { etaSeconds: 175, measuredAt: t1, seq: 2 }, t1);
    assert.equal(evaluatePickupEta(state, t1, false, false).remainingSeconds, 190);

    // Server jumps to 240 s (diff 50 > 30) -> re-anchored.
    state = applyServerEta(state, { etaSeconds: 240, measuredAt: t1, seq: 3 }, t1);
    assert.equal(evaluatePickupEta(state, t1, false, false).remainingSeconds, 240);
  });

  it('turns yellow only when BOTH remainingSeconds <= 60 AND near === true', () => {
    const t0 = 100_000;
    const state = applyServerEta(INITIAL_PICKUP_ETA, { etaSeconds: 90, measuredAt: t0, seq: 1 }, t0);

    // > 60 s and near === true -> false
    assert.equal(evaluatePickupEta(state, t0, true, false).warnYellow, false);

    // <= 60 s and near === false -> false
    const tNearZero = t0 + 30_000; // 60 s left
    assert.equal(evaluatePickupEta(state, tNearZero, false, false).warnYellow, false);

    // <= 60 s and near === true -> true
    assert.equal(evaluatePickupEta(state, tNearZero, true, false).warnYellow, true);
  });

  it('requests fresh ETA at 00:00, enforces 15 s cooldown, and restarts when ETA > 10 s', () => {
    const t0 = 100_000;
    let state = applyServerEta(INITIAL_PICKUP_ETA, { etaSeconds: 40, measuredAt: t0, seq: 1 }, t0);

    const tZero = t0 + 40_000;
    const atZero = evaluatePickupEta(state, tZero, true, false);
    assert.equal(atZero.remainingSeconds, 0);
    assert.equal(atZero.shouldRequestEta, true);
    assert.equal(atZero.warnYellow, true);

    state = markEtaRequested(state, tZero);
    const refreshingView = evaluatePickupEta(state, tZero + 5_000, true, false);
    assert.equal(refreshingView.mode, 'refreshing');
    assert.equal(refreshingView.shouldRequestEta, false);

    // Cooldown elapses without a response yet -> allows retry.
    assert.equal(
      evaluatePickupEta(state, tZero + ETA_REFRESH_COOLDOWN_MS, true, false).shouldRequestEta,
      true,
    );

    // Server responds with 45 s (> 10 s) -> countdown restarts.
    const tReply = tZero + 2_000;
    state = applyServerEta(state, { etaSeconds: 45, measuredAt: tReply, seq: 2 }, tReply);
    const restarted = evaluatePickupEta(state, tReply, true, false);
    assert.equal(restarted.mode, 'counting');
    assert.equal(restarted.remainingSeconds, 45);
    assert.equal(restarted.shouldRequestEta, false);
  });

  it('enters arriving mode when refreshed ETA <= 10 s and clears refreshing on null ETA', () => {
    const t0 = 100_000;
    let state = applyServerEta(INITIAL_PICKUP_ETA, { etaSeconds: 20, measuredAt: t0, seq: 1 }, t0);
    const tZero = t0 + 20_000;
    state = markEtaRequested(state, tZero);

    // Server returns 8 s (<= 10 s) -> arriving mode, re-checks every 15 s.
    state = applyServerEta(state, { etaSeconds: 8, measuredAt: tZero + 500, seq: 2 }, tZero + 500);
    const arriving = evaluatePickupEta(state, tZero + 500, true, false);
    assert.equal(arriving.mode, 'arriving');
    assert.equal(arriving.remainingSeconds, 0);
    assert.equal(arriving.shouldRequestEta, false);

    assert.equal(
      evaluatePickupEta(state, tZero + ETA_REFRESH_COOLDOWN_MS, true, false).shouldRequestEta,
      true,
    );

    // Null ETA clears refreshing cleanly.
    state = markEtaRequested(state, tZero + ETA_REFRESH_COOLDOWN_MS);
    state = applyServerEta(
      state,
      { etaSeconds: null, measuredAt: tZero + ETA_REFRESH_COOLDOWN_MS + 200, seq: 3 },
      tZero + ETA_REFRESH_COOLDOWN_MS + 200,
    );
    assert.equal(state.refreshing, false);
    assert.equal(
      evaluatePickupEta(state, tZero + ETA_REFRESH_COOLDOWN_MS + 200, true, false).mode,
      'arriving',
    );
  });

  it('returns mode none and suppresses requests when driver location is stale', () => {
    const t0 = 100_000;
    const state = applyServerEta(INITIAL_PICKUP_ETA, { etaSeconds: 0, measuredAt: t0, seq: 1 }, t0);
    const staleView = evaluatePickupEta(state, t0, true, true);
    assert.equal(staleView.mode, 'none');
    assert.equal(staleView.remainingSeconds, null);
    assert.equal(staleView.warnYellow, false);
    assert.equal(staleView.shouldRequestEta, false);
  });
});
