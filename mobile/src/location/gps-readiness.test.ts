import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gpsJoinBlockMessage, isGpsReadyForJoin, requiresGpsToJoin } from './gps-readiness.ts';

describe('requiresGpsToJoin', () => {
  it('requires GPS for pickup routes and skips it for dropoff or missing routes', () => {
    assert.equal(requiresGpsToJoin('pickup'), true);
    assert.equal(requiresGpsToJoin('dropoff'), false);
    assert.equal(requiresGpsToJoin(null), false);
    assert.equal(requiresGpsToJoin(undefined), false);
  });
});

describe('isGpsReadyForJoin', () => {
  const fix = { lat: 10.5, lng: -66.9 };

  it('blocks joining when there is no GPS fix yet', () => {
    assert.equal(isGpsReadyForJoin({ position: null, denied: false, issue: null, hint: null }), false);
  });

  it('blocks joining when permission is denied or GPS has a blocking issue', () => {
    assert.equal(isGpsReadyForJoin({ position: fix, denied: true, issue: 'denied', hint: null }), false);
    assert.equal(isGpsReadyForJoin({ position: fix, denied: false, issue: 'signal-lost', hint: null }), false);
    assert.equal(isGpsReadyForJoin({ position: fix, denied: false, issue: 'insecure', hint: null }), false);
    assert.equal(isGpsReadyForJoin({ position: fix, denied: false, issue: 'unsupported', hint: null }), false);
    assert.equal(isGpsReadyForJoin({ position: fix, denied: false, issue: 'in-app-browser', hint: null }), false);
  });

  it('allows joining once a valid fix is received with no blocking issue', () => {
    assert.equal(isGpsReadyForJoin({ position: fix, denied: false, issue: null, hint: null }), true);
    assert.equal(isGpsReadyForJoin({ position: fix, denied: false, issue: 'approximate', hint: 'Precisión baja' }), true);
  });
});

describe('gpsJoinBlockMessage', () => {
  it('prefers the platform recovery hint when present and falls back to clear Spanish messages', () => {
    assert.equal(
      gpsJoinBlockMessage({ position: null, denied: true, issue: 'denied', hint: 'Activa en Ajustes' }),
      'Activa en Ajustes',
    );
    assert.match(
      gpsJoinBlockMessage({ position: null, denied: true, issue: 'denied', hint: null }),
      /Activa el GPS/,
    );
    assert.match(
      gpsJoinBlockMessage({ position: null, denied: false, issue: 'signal-lost', hint: null }),
      /No se detecta señal GPS/,
    );
    assert.match(
      gpsJoinBlockMessage({ position: null, denied: false, issue: null, hint: null }),
      /Verificando tu GPS/,
    );
  });
});
