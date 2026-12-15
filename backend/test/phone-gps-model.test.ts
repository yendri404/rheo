import { describe, expect, it } from 'vitest';
import {
  createPhoneGpsSimulator,
  createRoadDriver,
  createSeededRng,
  offsetLatLng,
  shortestAngleDelta,
} from '../scripts/phone-gps-model.ts';

const ORIGIN = { lat: 10.5061, lng: -66.9146 };

describe('createPhoneGpsSimulator', () => {
  it('samples realistic noisy positions matching the 68% horizontal accuracy area definition', () => {
    const gps = createPhoneGpsSimulator({
      profile: 'poor',
      enableSpikes: false,
      rng: createSeededRng(101),
    });

    const total = 400;
    let insideAccuracyCircle = 0;
    const errors: number[] = [];
    const eastOffsets: number[] = [];

    for (let i = 0; i < total; i += 1) {
      const truthPos = offsetLatLng(ORIGIN, i * 12, 0);
      const fix = gps.sample({ pos: truthPos, bearing: 90, speedMps: 8, stopped: false }, 1500);
      errors.push(fix.errorMeters);
      if (fix.errorMeters <= fix.accuracy) insideAccuracyCircle += 1;
      const dLngMeters = (fix.reported.lng - truthPos.lng) * 111_320 * Math.cos((truthPos.lat * Math.PI) / 180);
      eastOffsets.push(dLngMeters);
    }

    const insideRatio = insideAccuracyCircle / total;
    // Android/iOS accuracy represents ~68% radial confidence; allow statistical tolerance around 0.68.
    expect(insideRatio).toBeGreaterThan(0.55);
    expect(insideRatio).toBeLessThan(0.82);

    // Verify temporal autocorrelation of drift (real GPS bias persists across consecutive fixes).
    let num = 0;
    let den = 0;
    for (let i = 1; i < eastOffsets.length; i += 1) {
      num += eastOffsets[i]! * eastOffsets[i - 1]!;
      den += eastOffsets[i - 1]! * eastOffsets[i - 1]!;
    }
    const lag1Autocorr = num / den;
    expect(lag1Autocorr).toBeGreaterThan(0.45);
  });

  it('produces noticeably wider accuracy areas and larger errors in poor vs good profiles', () => {
    const runProfile = (profile: 'good' | 'poor') => {
      const gps = createPhoneGpsSimulator({ profile, enableSpikes: false, rng: createSeededRng(77) });
      let accSum = 0;
      let errSum = 0;
      const n = 120;
      for (let i = 0; i < n; i += 1) {
        const fix = gps.sample({ pos: offsetLatLng(ORIGIN, i * 10, 0), bearing: 90, speedMps: 7, stopped: false }, 1500);
        accSum += fix.accuracy;
        errSum += fix.errorMeters;
      }
      return { meanAcc: accSum / n, meanErr: errSum / n };
    };

    const good = runProfile('good');
    const poor = runProfile('poor');
    expect(poor.meanAcc).toBeGreaterThan(good.meanAcc * 2.5);
    expect(poor.meanErr).toBeGreaterThan(good.meanErr * 2);
  });

  it('omits GPS course heading when stopped and aligns noisy heading when moving', () => {
    const gps = createPhoneGpsSimulator({ profile: 'urban', enableSpikes: false, rng: createSeededRng(202) });

    for (let i = 0; i < 20; i += 1) {
      const fix = gps.sample({ pos: ORIGIN, bearing: 90, speedMps: 0, stopped: true }, 1500);
      expect(fix.regime).toBe('stopped');
      expect(fix.heading).toBeNull();
      expect(fix.speed).toBeLessThan(0.5);
    }

    let alignedCount = 0;
    for (let i = 0; i < 30; i += 1) {
      const fix = gps.sample({ pos: offsetLatLng(ORIGIN, i * 15, 0), bearing: 90, speedMps: 10, stopped: false }, 1500);
      expect(fix.heading).not.toBeNull();
      if (fix.heading !== null && Math.abs(shortestAngleDelta(90, fix.heading)) < 45) {
        alignedCount += 1;
      }
    }
    expect(alignedCount).toBeGreaterThan(24);
  });

  it('emits coarse cell-tower fallbacks and teleport spikes when enabled, and none when disabled', () => {
    const withSpikes = createPhoneGpsSimulator({ profile: 'extreme', enableSpikes: true, rng: createSeededRng(303) });
    const withoutSpikes = createPhoneGpsSimulator({ profile: 'extreme', enableSpikes: false, rng: createSeededRng(303) });

    let coarseCount = 0;
    let teleportCount = 0;
    for (let i = 0; i < 300; i += 1) {
      const pos = offsetLatLng(ORIGIN, i * 10, 0);
      const a = withSpikes.sample({ pos, bearing: 90, speedMps: 8, stopped: false }, 1500);
      if (a.regime === 'coarse-spike') {
        coarseCount += 1;
        expect(a.accuracy).toBeGreaterThanOrEqual(115);
      }
      if (a.regime === 'teleport-spike') {
        teleportCount += 1;
        expect(a.errorMeters).toBeGreaterThanOrEqual(70);
      }

      const b = withoutSpikes.sample({ pos, bearing: 90, speedMps: 8, stopped: false }, 1500);
      expect(b.regime).not.toBe('coarse-spike');
      expect(b.regime).not.toBe('teleport-spike');
    }

    expect(coarseCount).toBeGreaterThan(0);
    expect(teleportCount).toBeGreaterThan(0);
  });
});

describe('createRoadDriver', () => {
  it('accelerates smoothly, slows for 90-degree corners, and finishes when loop is false', () => {
    const p0 = offsetLatLng(ORIGIN, 0, 0);
    const p1 = offsetLatLng(ORIGIN, 140, 0);
    const p2 = offsetLatLng(ORIGIN, 140, 140);
    const path: [number, number][] = [
      [p0.lng, p0.lat],
      [p1.lng, p1.lat],
      [p2.lng, p2.lat],
    ];

    const driver = createRoadDriver(path, {
      cruiseSpeedKmh: 36, // 10 m/s
      loop: false,
      enableStops: false,
      rng: createSeededRng(404),
    });

    let maxStraightSpeed = 0;
    let minCornerSpeed = Number.POSITIVE_INFINITY;
    let finished = false;

    for (let i = 0; i < 120; i += 1) {
      const state = driver.step(1000);
      if (state.totalDistanceMeters > 40 && state.totalDistanceMeters < 90) {
        maxStraightSpeed = Math.max(maxStraightSpeed, state.speedMps);
      }
      if (state.totalDistanceMeters > 115 && state.totalDistanceMeters < 155) {
        minCornerSpeed = Math.min(minCornerSpeed, state.speedMps);
      }
      if (state.finished) {
        finished = true;
        break;
      }
    }

    expect(finished).toBe(true);
    expect(maxStraightSpeed).toBeGreaterThan(7);
    expect(minCornerSpeed).toBeLessThan(maxStraightSpeed * 0.75);
  });

  it('performs realistic traffic-light stops and loops continuously when loop is true', () => {
    const pts = [
      offsetLatLng(ORIGIN, 0, 0),
      offsetLatLng(ORIGIN, 100, 0),
      offsetLatLng(ORIGIN, 100, 100),
      offsetLatLng(ORIGIN, 0, 100),
      offsetLatLng(ORIGIN, 0, 0),
    ];
    const path: [number, number][] = pts.map((p) => [p.lng, p.lat]);
    const driver = createRoadDriver(path, {
      cruiseSpeedKmh: 36,
      loop: true,
      enableStops: true,
      rng: createSeededRng(505),
    });

    let sawStoppedAfterMoving = false;
    let hasMoved = false;
    let maxLap = 1;

    for (let i = 0; i < 160; i += 1) {
      const state = driver.step(1000);
      if (state.speedMps > 3) hasMoved = true;
      if (hasMoved && state.stopped) sawStoppedAfterMoving = true;
      maxLap = Math.max(maxLap, state.lap);
    }

    expect(sawStoppedAfterMoving).toBe(true);
    expect(maxLap).toBeGreaterThanOrEqual(2);
  });
});
