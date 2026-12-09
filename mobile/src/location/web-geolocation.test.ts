import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  acquireScreenWakeLock,
  detectWebLocationEnvironment,
  queryGeolocationPermission,
  recoveryHintForIssue,
} from './web-geolocation.ts';

describe('detectWebLocationEnvironment', () => {
  it('detects insecure HTTP context', () => {
    const env = detectWebLocationEnvironment({ isSecureContext: false }, { geolocation: {}, userAgent: 'Chrome/120' });
    assert.equal(env.secureContext, false);
    assert.equal(env.supported, true);
  });

  it('detects iOS Safari vs third-party iOS browsers and Android Chrome', () => {
    assert.equal(
      detectWebLocationEnvironment(
        { isSecureContext: true },
        { geolocation: {}, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1' },
      ).browser,
      'ios-safari',
    );
    assert.equal(
      detectWebLocationEnvironment(
        { isSecureContext: true },
        { geolocation: {}, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) CriOS/123.0 Safari/604.1' },
      ).browser,
      'ios-other',
    );
    assert.equal(
      detectWebLocationEnvironment(
        { isSecureContext: true },
        { geolocation: {}, userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/123.0.0.0 Mobile Safari/537.36' },
      ).browser,
      'android-chrome',
    );
  });

  it('detects in-app WebViews like Instagram and Facebook', () => {
    const ig = detectWebLocationEnvironment(
      { isSecureContext: true },
      { geolocation: {}, userAgent: 'Mozilla/5.0 (Linux; Android 14) Instagram 320.0.0.0' },
    );
    assert.equal(ig.inAppBrowser, true);
  });
});

describe('recoveryHintForIssue', () => {
  it('returns null when there is no issue', () => {
    assert.equal(recoveryHintForIssue(null, 'driver'), null);
  });

  it('returns HTTPS hint for insecure contexts and Safari instructions for iOS Safari denied', () => {
    const insecure = recoveryHintForIssue('insecure', 'driver', {
      secureContext: false,
      supported: true,
      inAppBrowser: false,
      browser: 'android-chrome',
    });
    assert.match(insecure ?? '', /HTTPS/);

    const safariDenied = recoveryHintForIssue('denied', 'passenger', {
      secureContext: true,
      supported: true,
      inAppBrowser: false,
      browser: 'ios-safari',
    });
    assert.match(safariDenied ?? '', /Safari/);
  });
});

describe('queryGeolocationPermission', () => {
  it('returns permission state when supported and null when unsupported or throwing', async () => {
    assert.equal(await queryGeolocationPermission({ permissions: { query: async () => ({ state: 'denied' }) } }), 'denied');
    assert.equal(await queryGeolocationPermission({}), null);
    assert.equal(
      await queryGeolocationPermission({
        permissions: {
          query: async () => {
            throw new Error('unsupported');
          },
        },
      }),
      null,
    );
  });
});

describe('acquireScreenWakeLock', () => {
  it('acquires and releases a wake lock when supported, and no-ops when unsupported or rejected', async () => {
    let released = false;
    const handle = await acquireScreenWakeLock({
      wakeLock: {
        request: async () => ({
          released: false,
          release: async () => {
            released = true;
          },
        }),
      },
    });
    handle.release();
    assert.equal(released, true);

    const fallback = await acquireScreenWakeLock({
      wakeLock: {
        request: async () => {
          throw new Error('NotAllowedError');
        },
      },
    });
    fallback.release();
  });
});
