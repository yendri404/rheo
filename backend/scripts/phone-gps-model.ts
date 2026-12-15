// Realistic smartphone GPS & vehicle kinematics model for street-snapping simulations.
//
// Models how an actual phone's fused GNSS/GPS behaves in a real city rather than sending exact
// coordinates on the centerline:
// - Dynamic horizontal accuracy radius (`accuracy` in meters, representing the 68% confidence
//   "area of location" circle as defined by Android Location.getAccuracy / iOS horizontalAccuracy).
// - Temporally-correlated 2D multipath/atmospheric drift (Ornstein-Uhlenbeck process) combined
//   with per-fix measurement jitter, so positions wander organically inside/around the location area
//   and can persistently bias toward parallel streets or sidewalks for 10-25 s.
// - Periodic urban-canyon / building-shadow stretches with widened accuracy radius.
// - Occasional coarse cell-tower/Wi-Fi fallback regressions and single-fix multipath teleport spikes.
// - Realistic speed-gated noisy GPS course (`heading: null` when stopped or crawling) and fix-interval
//   jitter with occasional brief stalls.
// - Smooth urban driving kinematics: acceleration, corner slow-downs, organic speed variation, and
//   periodic traffic-light stops.

export type LatLng = { lat: number; lng: number };

export type GpsProfileName = 'good' | 'urban' | 'poor' | 'extreme';

export type GpsRegime = 'normal' | 'canyon' | 'stopped' | 'coarse-spike' | 'teleport-spike';

export type GpsProfileConfig = {
  /** Minimum normal horizontal accuracy radius (meters). */
  accuracyMinMeters: number;
  /** Typical steady-state accuracy radius on normal streets (meters). */
  accuracyTypicalMeters: number;
  /** Maximum normal accuracy radius outside urban canyons (meters). */
  accuracyMaxMeters: number;
  /** Degraded accuracy radius range inside urban canyons / heavy tree or building cover (meters). */
  canyonAccuracyMinMeters: number;
  canyonAccuracyMaxMeters: number;
  /** Average probability per second of entering an urban-canyon stretch. */
  canyonEnterProbPerSec: number;
  /** Mean duration of an urban-canyon stretch (seconds). */
  canyonMeanDurationSec: number;
  /** Correlation time (seconds) for persistent multipath/atmospheric drift while moving. */
  biasCorrelationSec: number;
  /** Share of 2D error variance in slow correlated drift vs per-fix white jitter (0..1). */
  biasVarianceShare: number;
  /** Per-fix probability of a coarse cell-tower / Wi-Fi fallback regression spike. */
  coarseSpikeProb: number;
  /** Per-fix probability of a single-fix impossible-speed multipath teleport glitch. */
  teleportSpikeProb: number;
  /** Fractional timing jitter applied to the base fix interval (e.g. 0.28 = ±28%). */
  intervalJitterFraction: number;
  /** Per-fix probability of a brief GPS lag/stall (2.5-4.5 s delay). */
  stallProb: number;
};

export const GPS_PROFILES: Record<GpsProfileName, GpsProfileConfig> = {
  good: {
    accuracyMinMeters: 4,
    accuracyTypicalMeters: 8,
    accuracyMaxMeters: 14,
    canyonAccuracyMinMeters: 15,
    canyonAccuracyMaxMeters: 26,
    canyonEnterProbPerSec: 0.008,
    canyonMeanDurationSec: 10,
    biasCorrelationSec: 12,
    biasVarianceShare: 0.72,
    coarseSpikeProb: 0.002,
    teleportSpikeProb: 0.002,
    intervalJitterFraction: 0.15,
    stallProb: 0.01,
  },
  urban: {
    accuracyMinMeters: 9,
    accuracyTypicalMeters: 17,
    accuracyMaxMeters: 28,
    canyonAccuracyMinMeters: 26,
    canyonAccuracyMaxMeters: 46,
    canyonEnterProbPerSec: 0.018,
    canyonMeanDurationSec: 14,
    biasCorrelationSec: 14,
    biasVarianceShare: 0.78,
    coarseSpikeProb: 0.01,
    teleportSpikeProb: 0.006,
    intervalJitterFraction: 0.22,
    stallProb: 0.03,
  },
  poor: {
    accuracyMinMeters: 16,
    accuracyTypicalMeters: 30,
    accuracyMaxMeters: 48,
    canyonAccuracyMinMeters: 42,
    canyonAccuracyMaxMeters: 74,
    canyonEnterProbPerSec: 0.028,
    canyonMeanDurationSec: 18,
    biasCorrelationSec: 15,
    biasVarianceShare: 0.8,
    coarseSpikeProb: 0.025,
    teleportSpikeProb: 0.015,
    intervalJitterFraction: 0.28,
    stallProb: 0.05,
  },
  extreme: {
    accuracyMinMeters: 25,
    accuracyTypicalMeters: 44,
    accuracyMaxMeters: 64,
    canyonAccuracyMinMeters: 58,
    canyonAccuracyMaxMeters: 95,
    canyonEnterProbPerSec: 0.04,
    canyonMeanDurationSec: 22,
    biasCorrelationSec: 16,
    biasVarianceShare: 0.82,
    coarseSpikeProb: 0.05,
    teleportSpikeProb: 0.03,
    intervalJitterFraction: 0.35,
    stallProb: 0.08,
  },
};

export type PhoneGpsOptions = {
  profile?: GpsProfileName;
  baseIntervalMs?: number;
  accuracyMinMeters?: number;
  accuracyMaxMeters?: number;
  enableSpikes?: boolean;
  rng?: () => number;
};

export type VehicleTruth = {
  pos: LatLng;
  bearing: number;
  speedMps: number;
  stopped: boolean;
};

export type PhoneGpsFix = {
  reported: LatLng;
  truth: LatLng;
  /** Reported horizontal 68%-confidence accuracy radius in meters ("area of location"). */
  accuracy: number;
  /** Reported speed in m/s. */
  speed: number;
  /** Reported GPS course in degrees [0, 360), or null when stopped/crawling. */
  heading: number | null;
  /** True horizontal distance (meters) between `truth` and `reported`. */
  errorMeters: number;
  regime: GpsRegime;
  /** Recommended delay (ms) until the next simulated GPS fix. */
  nextDelayMs: number;
};

export type PhoneGpsSimulator = {
  sample(truth: VehicleTruth, dtMs: number): PhoneGpsFix;
};

export type RoadDriverOptions = {
  /** Target cruising speed on straight urban streets (km/h). */
  cruiseSpeedKmh?: number;
  /** Whether to loop around the polyline continuously. */
  loop?: boolean;
  /** Enable realistic traffic-light / intersection stops. */
  enableStops?: boolean;
  rng?: () => number;
};

export type RoadDriverState = VehicleTruth & {
  finished: boolean;
  totalDistanceMeters: number;
  lap: number;
};

export type RoadDriver = {
  step(dtMs: number): RoadDriverState;
  current(): RoadDriverState;
};

const EARTH_RADIUS_M = 6_371_000;
/** For isotropic 2D Gaussian (X,Y)~N(0, sigma^2), P(R <= 1.515*sigma) ~= 0.6827 (Android/iOS accuracy definition). */
const RAYLEIGH_68_FACTOR = 1.515;
/** Below ~1.8 m/s (~6.5 km/h), phone GPS chips omit or invalidate course heading. */
const MIN_COURSE_SPEED_MPS = 1.8;

/** Deterministic Mulberry32 PRNG returning numbers in [0, 1). */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeHeading(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

export function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

export function distanceMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDegrees(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return normalizeHeading((Math.atan2(y, x) * 180) / Math.PI);
}

/** Shifts `origin` by `(eastMeters, northMeters)` on a local tangent plane. */
export function offsetLatLng(origin: LatLng, eastMeters: number, northMeters: number): LatLng {
  const lat = origin.lat + northMeters / 111_132;
  const cosLat = Math.max(0.1, Math.cos((origin.lat * Math.PI) / 180));
  const lng = origin.lng + eastMeters / (111_320 * cosLat);
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
  };
}

/** Box-Muller standard normal N(0, 1) sampler. */
function makeGaussian(rng: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = rng();
    while (v <= 1e-12) v = rng();
    const mag = Math.sqrt(-2 * Math.log(u));
    const angle = 2 * Math.PI * v;
    spare = mag * Math.sin(angle);
    return mag * Math.cos(angle);
  };
}

/**
 * Stateful smartphone GPS simulator producing realistic accuracy circles, correlated urban drift,
 * per-fix measurement jitter, urban canyons, coarse cell-tower fallbacks, and multipath spikes.
 */
export function createPhoneGpsSimulator(options: PhoneGpsOptions = {}): PhoneGpsSimulator {
  const baseProfile = GPS_PROFILES[options.profile ?? 'poor'];
  const minAcc = options.accuracyMinMeters ?? baseProfile.accuracyMinMeters;
  const maxAcc = Math.max(minAcc + 2, options.accuracyMaxMeters ?? baseProfile.accuracyMaxMeters);
  const typicalAcc = clamp(baseProfile.accuracyTypicalMeters, minAcc, maxAcc);
  const canyonMinAcc = Math.max(minAcc, baseProfile.canyonAccuracyMinMeters);
  const canyonMaxAcc = Math.max(canyonMinAcc + 5, baseProfile.canyonAccuracyMaxMeters);
  const baseIntervalMs = Math.max(500, options.baseIntervalMs ?? 1500);
  const enableSpikes = options.enableSpikes ?? true;
  const rng = options.rng ?? Math.random;
  const gaussian = makeGaussian(rng);

  let currentAccuracy = typicalAcc;
  let canyonRemainingSec = 0;
  let coarseRemainingFixes = 0;
  // Unit-variance normalized 2D bias vector; scaled by sqrt(biasVarianceShare) * sigma at each fix.
  let normBiasE = gaussian();
  let normBiasN = gaussian();
  let prevReported: LatLng | null = null;
  let fixCount = 0;

  function computeNextDelayMs(): number {
    if (rng() < baseProfile.stallProb) {
      return Math.round(2500 + rng() * 2000);
    }
    const jitter = (rng() * 2 - 1) * baseProfile.intervalJitterFraction;
    return Math.max(600, Math.round(baseIntervalMs * (1 + jitter)));
  }

  return {
    sample(truth, dtMs) {
      fixCount += 1;
      const dtSec = clamp(dtMs / 1000, 0.25, 10);

      // 1. Update urban-canyon regime (building shadows, underpasses, narrow streets).
      if (canyonRemainingSec > 0) {
        canyonRemainingSec = Math.max(0, canyonRemainingSec - dtSec);
      } else if (rng() < 1 - Math.exp(-baseProfile.canyonEnterProbPerSec * dtSec)) {
        canyonRemainingSec = baseProfile.canyonMeanDurationSec * (0.5 + rng());
      }

      // 2. Evolve reported horizontal accuracy radius ("area of location") via mean-reverting walk.
      const inCanyon = canyonRemainingSec > 0;
      const targetAcc = inCanyon
        ? canyonMinAcc + rng() * (canyonMaxAcc - canyonMinAcc)
        : typicalAcc + gaussian() * ((maxAcc - minAcc) * 0.22);
      const accAlpha = 1 - Math.exp(-dtSec / 8);
      const accFloor = inCanyon ? canyonMinAcc * 0.85 : minAcc;
      const accCeil = inCanyon ? canyonMaxAcc : maxAcc;
      currentAccuracy = clamp(currentAccuracy + (targetAcc - currentAccuracy) * accAlpha, accFloor, accCeil);

      // 3. Evolve correlated multipath/atmospheric bias (Ornstein-Uhlenbeck process).
      const tauSec = truth.stopped ? baseProfile.biasCorrelationSec * 1.8 : baseProfile.biasCorrelationSec;
      const decay = Math.exp(-dtSec / tauSec);
      const innovation = Math.sqrt(Math.max(0, 1 - decay * decay));
      normBiasE = normBiasE * decay + innovation * gaussian();
      normBiasN = normBiasN * decay + innovation * gaussian();
      // Keep extreme 3.5-sigma tails realistic without runaway outliers.
      normBiasE = clamp(normBiasE, -2.8, 2.8);
      normBiasN = clamp(normBiasN, -2.8, 2.8);

      // 4. Determine whether this fix suffers a coarse cell/Wi-Fi fallback or single-fix teleport spike.
      // Never fire a spike on the very first fix so initial lock starts plausibly near the driver.
      let regime: GpsRegime = truth.stopped ? 'stopped' : inCanyon ? 'canyon' : 'normal';
      let reportedAccuracy = currentAccuracy;
      let eastErr: number;
      let northErr: number;

      if (enableSpikes && fixCount > 2 && coarseRemainingFixes > 0) {
        coarseRemainingFixes -= 1;
        regime = 'coarse-spike';
      } else if (enableSpikes && fixCount > 2 && rng() < baseProfile.coarseSpikeProb) {
        regime = 'coarse-spike';
        coarseRemainingFixes = rng() < 0.35 ? 1 : 0;
      } else if (enableSpikes && fixCount > 2 && !truth.stopped && rng() < baseProfile.teleportSpikeProb) {
        regime = 'teleport-spike';
      }

      if (regime === 'coarse-spike') {
        reportedAccuracy = 115 + rng() * 145;
        const angle = rng() * 2 * Math.PI;
        const jumpMeters = 55 + rng() * 85;
        eastErr = Math.cos(angle) * jumpMeters;
        northErr = Math.sin(angle) * jumpMeters;
      } else if (regime === 'teleport-spike') {
        // Multipath reflection glitch: sudden impossible jump with deceptively normal accuracy.
        reportedAccuracy = clamp(currentAccuracy * (0.9 + rng() * 0.4), minAcc, canyonMaxAcc);
        const angle = rng() * 2 * Math.PI;
        const jumpMeters = 80 + rng() * 65;
        eastErr = Math.cos(angle) * jumpMeters;
        northErr = Math.sin(angle) * jumpMeters;
      } else {
        const sigmaTotal = reportedAccuracy / RAYLEIGH_68_FACTOR;
        const biasScale = Math.sqrt(baseProfile.biasVarianceShare) * sigmaTotal;
        // Stationary phones show lighter high-frequency jitter due to accelerometer/Kalman damping.
        const jitterShare = truth.stopped ? (1 - baseProfile.biasVarianceShare) * 0.45 : 1 - baseProfile.biasVarianceShare;
        const jitterScale = Math.sqrt(jitterShare) * sigmaTotal;

        eastErr = normBiasE * biasScale + gaussian() * jitterScale;
        northErr = normBiasN * biasScale + gaussian() * jitterScale;
      }

      const reported = offsetLatLng(truth.pos, eastErr, northErr);
      const errorMeters = distanceMeters(truth.pos, reported);

      // 5. Realistic phone speed and speed-gated noisy GPS course.
      let reportedSpeed: number;
      if (truth.stopped || regime === 'coarse-spike') {
        reportedSpeed = rng() < 0.75 ? 0 : Number((rng() * 0.35).toFixed(2));
      } else {
        const speedNoise = gaussian() * Math.min(0.9, 0.25 + reportedAccuracy * 0.015);
        reportedSpeed = Number(Math.max(0, truth.speedMps + speedNoise).toFixed(2));
      }

      let heading: number | null = null;
      if (!truth.stopped && regime !== 'coarse-spike' && reportedSpeed >= MIN_COURSE_SPEED_MPS) {
        // Heading noise narrows with speed and widens with poor GPS accuracy.
        const speedFactor = clamp(6 / Math.max(reportedSpeed, 1.8), 0.4, 2.2);
        const accFactor = clamp(reportedAccuracy / 20, 0.5, 2.5);
        const headingSigmaDeg = 4.5 * speedFactor * accFactor;
        let baseHeading = truth.bearing;
        if (prevReported && distanceMeters(prevReported, reported) >= 4) {
          const observedBearing = bearingDegrees(prevReported, reported);
          const blendWeight = clamp(0.35 * accFactor, 0.15, 0.55);
          baseHeading = normalizeHeading(truth.bearing + shortestAngleDelta(truth.bearing, observedBearing) * blendWeight);
        }
        heading = Math.round(normalizeHeading(baseHeading + gaussian() * headingSigmaDeg));
      }

      if (regime !== 'coarse-spike' && regime !== 'teleport-spike') {
        prevReported = reported;
      }

      return {
        reported,
        truth: { lat: Number(truth.pos.lat.toFixed(6)), lng: Number(truth.pos.lng.toFixed(6)) },
        accuracy: Number(reportedAccuracy.toFixed(1)),
        speed: reportedSpeed,
        heading,
        errorMeters: Number(errorMeters.toFixed(1)),
        regime,
        nextDelayMs: computeNextDelayMs(),
      };
    },
  };
}

/**
 * Looks ahead along `path` to estimate the sharpest upcoming turn within `lookaheadMeters`,
 * so the simulated driver naturally decelerates before intersections and corners.
 */
function upcomingTurnDegrees(
  path: ReadonlyArray<[number, number]>,
  segIndex: number,
  segOffset: number,
  lookaheadMeters = 45,
): number {
  if (path.length < 3 || segIndex >= path.length - 1) return 0;
  const a0: LatLng = { lat: path[segIndex]![1], lng: path[segIndex]![0] };
  const b0: LatLng = { lat: path[segIndex + 1]![1], lng: path[segIndex + 1]![0] };
  let prevBearing = bearingDegrees(a0, b0);
  let remaining = lookaheadMeters - Math.max(0, distanceMeters(a0, b0) - segOffset);
  let maxTurn = 0;

  for (let i = segIndex + 1; i < path.length - 1 && remaining > 0; i += 1) {
    const a: LatLng = { lat: path[i]![1], lng: path[i]![0] };
    const b: LatLng = { lat: path[i + 1]![1], lng: path[i + 1]![0] };
    const segLen = distanceMeters(a, b);
    if (segLen < 1) continue;
    const nextBearing = bearingDegrees(a, b);
    const turn = Math.abs(shortestAngleDelta(prevBearing, nextBearing));
    if (turn > maxTurn) maxTurn = turn;
    prevBearing = nextBearing;
    remaining -= segLen;
  }

  return maxTurn;
}

/**
 * Drives smoothly along a real-street `[lng, lat][]` polyline with realistic city speed variation,
 * corner deceleration, and periodic traffic-light stops.
 */
export function createRoadDriver(
  path: ReadonlyArray<[number, number]>,
  options: RoadDriverOptions = {},
): RoadDriver {
  if (path.length < 2) {
    throw new Error('RoadDriver requires a polyline with at least 2 coordinates.');
  }

  const cruiseMps = Math.max(2, ((options.cruiseSpeedKmh ?? 32) * 1000) / 3600);
  const loop = options.loop ?? true;
  const enableStops = options.enableStops ?? true;
  const rng = options.rng ?? Math.random;

  let segIndex = 0;
  let segOffset = 0;
  let currentSpeedMps = 0;
  let totalDistanceMeters = 0;
  let lap = 1;
  let finished = false;
  let speedMoodFactor = 1;
  let stopHoldRemainingSec = 0;
  let stopCooldownSec = enableStops ? 18 + rng() * 25 : Number.POSITIVE_INFINITY;
  let brakingForStop = false;

  const initialA: LatLng = { lat: path[0]![1], lng: path[0]![0] };
  const initialB: LatLng = { lat: path[1]![1], lng: path[1]![0] };
  let currentPos: LatLng = { ...initialA };
  let currentBearing = bearingDegrees(initialA, initialB);

  function advanceDistance(stepMeters: number): void {
    let remaining = stepMeters;
    while (remaining > 0 && segIndex < path.length - 1) {
      const a: LatLng = { lat: path[segIndex]![1], lng: path[segIndex]![0] };
      const b: LatLng = { lat: path[segIndex + 1]![1], lng: path[segIndex + 1]![0] };
      const segLen = distanceMeters(a, b);
      if (segLen < 0.1) {
        segIndex += 1;
        segOffset = 0;
        continue;
      }
      const left = segLen - segOffset;
      if (remaining < left) {
        segOffset += remaining;
        const t = segOffset / segLen;
        currentPos = {
          lat: a.lat + (b.lat - a.lat) * t,
          lng: a.lng + (b.lng - a.lng) * t,
        };
        currentBearing = bearingDegrees(a, b);
        totalDistanceMeters += remaining;
        remaining = 0;
        break;
      }
      totalDistanceMeters += left;
      remaining -= left;
      segIndex += 1;
      segOffset = 0;
      currentPos = { ...b };
      currentBearing = bearingDegrees(a, b);

      if (segIndex >= path.length - 1) {
        if (loop) {
          segIndex = 0;
          segOffset = 0;
          lap += 1;
        } else {
          finished = true;
          currentSpeedMps = 0;
          break;
        }
      }
    }
  }

  function snapshot(): RoadDriverState {
    return {
      pos: { ...currentPos },
      bearing: currentBearing,
      speedMps: currentSpeedMps,
      stopped: currentSpeedMps < 0.25,
      finished,
      totalDistanceMeters,
      lap,
    };
  }

  return {
    current: snapshot,

    step(dtMs) {
      if (finished) return snapshot();
      const dtSec = clamp(dtMs / 1000, 0.1, 10);

      // Gentle organic variation in driver's cruising speed (±15%).
      speedMoodFactor = clamp(speedMoodFactor + (rng() * 2 - 1) * 0.04 * dtSec, 0.85, 1.15);

      if (enableStops) {
        if (stopHoldRemainingSec > 0) {
          stopHoldRemainingSec = Math.max(0, stopHoldRemainingSec - dtSec);
          currentSpeedMps = 0;
          if (stopHoldRemainingSec === 0) {
            stopCooldownSec = 25 + rng() * 35;
          }
          return snapshot();
        }
        if (brakingForStop) {
          currentSpeedMps = Math.max(0, currentSpeedMps - 2.6 * dtSec);
          advanceDistance(currentSpeedMps * dtSec);
          if (currentSpeedMps <= 0.15) {
            currentSpeedMps = 0;
            brakingForStop = false;
            stopHoldRemainingSec = 6 + rng() * 8;
          }
          return snapshot();
        }
        stopCooldownSec -= dtSec;
        if (stopCooldownSec <= 0) {
          brakingForStop = true;
        }
      }

      const turnDeg = upcomingTurnDegrees(path, segIndex, segOffset);
      const cornerFactor = turnDeg > 30 ? clamp(1 - ((turnDeg - 30) / 90) * 0.62, 0.35, 1) : 1;
      const targetSpeed = cruiseMps * speedMoodFactor * cornerFactor;

      const maxAccel = 1.9; // m/s^2
      const maxBrake = 2.8; // m/s^2
      if (currentSpeedMps < targetSpeed) {
        currentSpeedMps = Math.min(targetSpeed, currentSpeedMps + maxAccel * dtSec);
      } else {
        currentSpeedMps = Math.max(targetSpeed, currentSpeedMps - maxBrake * dtSec);
      }

      advanceDistance(currentSpeedMps * dtSec);
      return snapshot();
    },
  };
}
