// Realistic smartphone GPS & vehicle kinematics model for street-snapping simulations.
//
// Models how an actual phone's fused location stack (Android FusedLocationProvider / iOS
// CoreLocation: GNSS + Doppler velocity + IMU Kalman filter) behaves on real city streets:
// - The vehicle smoothly follows the real road polyline (curves, intersections, corner slow-downs,
//   organic speed variation, occasional traffic-light stops).
// - Absolute position error is a SLOW, CONTINUOUS 2D drift in meters (multipath / atmospheric
//   bias, changing at ~0.3-1.5 m/s), NOT wild per-fix white noise. Consecutive fixes progress
//   smoothly forward along the street's exact geometry, offset laterally/longitudinally inside
//   the phone's dynamic "area of location" (`accuracy` radius).
// - Per-fix random jitter is small (~0.5-2.5 m), and drops further when stopped (zero-velocity
//   accelerometer damping).
// - Reported `accuracy` (horizontal uncertainty radius in meters) smoothly widens in periodic
//   urban-canyon stretches and tracks the current error envelope realistically.
// - Rare coarse cell-tower/Wi-Fi fallback regressions and single-fix multipath teleport spikes
//   exercise the app's anti-spike filter without turning normal driving into random noise.

export type LatLng = { lat: number; lng: number };

export type GpsProfileName = 'good' | 'urban' | 'poor' | 'extreme';

export type GpsRegime = 'normal' | 'canyon' | 'stopped' | 'coarse-spike' | 'teleport-spike';

export type GpsProfileConfig = {
  /** Normal horizontal accuracy radius range (meters) reported as the phone's "area of location". */
  accuracyMinMeters: number;
  accuracyTypicalMeters: number;
  accuracyMaxMeters: number;
  /** Degraded accuracy radius range inside urban canyons / heavy building cover (meters). */
  canyonAccuracyMinMeters: number;
  canyonAccuracyMaxMeters: number;
  /** Steady-state RMS of slow multipath/atmospheric position drift in normal streets (meters). */
  biasRmsMeters: number;
  /** Steady-state RMS of slow position drift inside urban canyons (meters). */
  canyonBiasRmsMeters: number;
  /** Maximum rate at which slow drift can shift per second in normal streets (m/s). */
  maxBiasSlewMps: number;
  /** Maximum rate at which slow drift can shift per second in urban canyons (m/s). */
  canyonMaxBiasSlewMps: number;
  /** Correlation time (seconds) of the slow multipath bias walk. */
  biasCorrelationSec: number;
  /** Per-fix independent measurement jitter RMS while moving on normal streets (meters). */
  jitterRmsMeters: number;
  /** Per-fix independent measurement jitter RMS inside urban canyons (meters). */
  canyonJitterRmsMeters: number;
  /** Per-fix jitter RMS while stopped (accelerometer zero-velocity damping, meters). */
  stoppedJitterRmsMeters: number;
  /** Average probability per second of entering an urban-canyon stretch. */
  canyonEnterProbPerSec: number;
  /** Mean duration of an urban-canyon stretch (seconds). */
  canyonMeanDurationSec: number;
  /** Rare per-fix probability of a coarse cell-tower / Wi-Fi fallback regression spike. */
  coarseSpikeProb: number;
  /** Rare per-fix probability of a single-fix impossible-speed multipath teleport glitch. */
  teleportSpikeProb: number;
  /** Fractional timing jitter applied to the base fix interval (e.g. 0.15 = ±15%). */
  intervalJitterFraction: number;
  /** Per-fix probability of a brief GPS lag/stall (2.5-4.0 s delay). */
  stallProb: number;
};

export const GPS_PROFILES: Record<GpsProfileName, GpsProfileConfig> = {
  good: {
    accuracyMinMeters: 4,
    accuracyTypicalMeters: 8,
    accuracyMaxMeters: 13,
    canyonAccuracyMinMeters: 13,
    canyonAccuracyMaxMeters: 22,
    biasRmsMeters: 2.5,
    canyonBiasRmsMeters: 5.5,
    maxBiasSlewMps: 0.45,
    canyonMaxBiasSlewMps: 0.9,
    biasCorrelationSec: 45,
    jitterRmsMeters: 0.5,
    canyonJitterRmsMeters: 0.9,
    stoppedJitterRmsMeters: 0.35,
    canyonEnterProbPerSec: 0.005,
    canyonMeanDurationSec: 12,
    coarseSpikeProb: 0,
    teleportSpikeProb: 0,
    intervalJitterFraction: 0.1,
    stallProb: 0.005,
  },
  urban: {
    accuracyMinMeters: 9,
    accuracyTypicalMeters: 16,
    accuracyMaxMeters: 25,
    canyonAccuracyMinMeters: 24,
    canyonAccuracyMaxMeters: 40,
    biasRmsMeters: 5.0,
    canyonBiasRmsMeters: 10.5,
    maxBiasSlewMps: 0.75,
    canyonMaxBiasSlewMps: 1.4,
    biasCorrelationSec: 45,
    jitterRmsMeters: 0.9,
    canyonJitterRmsMeters: 1.5,
    stoppedJitterRmsMeters: 0.6,
    canyonEnterProbPerSec: 0.012,
    canyonMeanDurationSec: 16,
    coarseSpikeProb: 0.002,
    teleportSpikeProb: 0.001,
    intervalJitterFraction: 0.15,
    stallProb: 0.015,
  },
  poor: {
    accuracyMinMeters: 16,
    accuracyTypicalMeters: 26,
    accuracyMaxMeters: 38,
    canyonAccuracyMinMeters: 36,
    canyonAccuracyMaxMeters: 62,
    biasRmsMeters: 8.5,
    canyonBiasRmsMeters: 16.0,
    maxBiasSlewMps: 1.1,
    canyonMaxBiasSlewMps: 1.9,
    biasCorrelationSec: 42,
    jitterRmsMeters: 1.4,
    canyonJitterRmsMeters: 2.2,
    stoppedJitterRmsMeters: 0.9,
    canyonEnterProbPerSec: 0.02,
    canyonMeanDurationSec: 20,
    coarseSpikeProb: 0.004,
    teleportSpikeProb: 0.002,
    intervalJitterFraction: 0.2,
    stallProb: 0.025,
  },
  extreme: {
    accuracyMinMeters: 24,
    accuracyTypicalMeters: 38,
    accuracyMaxMeters: 54,
    canyonAccuracyMinMeters: 52,
    canyonAccuracyMaxMeters: 85,
    biasRmsMeters: 13.0,
    canyonBiasRmsMeters: 23.0,
    maxBiasSlewMps: 1.5,
    canyonMaxBiasSlewMps: 2.5,
    biasCorrelationSec: 38,
    jitterRmsMeters: 2.0,
    canyonJitterRmsMeters: 3.0,
    stoppedJitterRmsMeters: 1.2,
    canyonEnterProbPerSec: 0.03,
    canyonMeanDurationSec: 24,
    coarseSpikeProb: 0.01,
    teleportSpikeProb: 0.005,
    intervalJitterFraction: 0.25,
    stallProb: 0.04,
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
  /** Reported horizontal uncertainty radius in meters ("area of location"). */
  accuracy: number;
  /** Reported speed in m/s. */
  speed: number;
  /** Reported Doppler GPS course in degrees [0, 360), or null when stopped/crawling. */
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
/** Below ~1.8 m/s (~6.5 km/h), phone GPS chips omit or invalidate course heading. */
const MIN_COURSE_SPEED_MPS = 1.8;
/** Minimum number of initial fixes before any rare spike anomaly can fire. */
const SPIKE_WARMUP_FIXES = 12;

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
 * Stateful smartphone GPS simulator modeling fused GNSS + Doppler + IMU Kalman output:
 * smooth forward tracking along streets with slow, rate-limited multipath drift inside
 * a dynamic horizontal accuracy radius, mild per-fix jitter, urban canyons, and rare spikes.
 */
export function createPhoneGpsSimulator(options: PhoneGpsOptions = {}): PhoneGpsSimulator {
  const baseProfile = GPS_PROFILES[options.profile ?? 'poor'];
  const minAcc = options.accuracyMinMeters ?? baseProfile.accuracyMinMeters;
  const maxAcc = Math.max(minAcc + 2, options.accuracyMaxMeters ?? baseProfile.accuracyMaxMeters);
  const typicalAcc = clamp(baseProfile.accuracyTypicalMeters, minAcc, maxAcc);
  const accScale = typicalAcc / Math.max(1, baseProfile.accuracyTypicalMeters);
  const canyonMinAcc = Math.max(minAcc, baseProfile.canyonAccuracyMinMeters * accScale);
  const canyonMaxAcc = Math.max(canyonMinAcc + 5, baseProfile.canyonAccuracyMaxMeters * accScale);
  const baseIntervalMs = Math.max(500, options.baseIntervalMs ?? 1500);
  const enableSpikes = options.enableSpikes ?? true;
  const rng = options.rng ?? Math.random;
  const gaussian = makeGaussian(rng);

  let currentAccuracy = typicalAcc;
  let canyonRemainingSec = 0;
  let coarseRemainingFixes = 0;
  // Persistent 2D bias vector directly in METERS so accuracy radius changes never teleport the fix.
  const initBiasAxisSigma = (baseProfile.biasRmsMeters * accScale) / Math.SQRT2;
  let biasE = clamp(gaussian() * initBiasAxisSigma * 0.7, -baseProfile.biasRmsMeters, baseProfile.biasRmsMeters);
  let biasN = clamp(gaussian() * initBiasAxisSigma * 0.7, -baseProfile.biasRmsMeters, baseProfile.biasRmsMeters);
  let fixCount = 0;

  function computeNextDelayMs(): number {
    if (rng() < baseProfile.stallProb) {
      return Math.round(2500 + rng() * 1500);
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
      } else if (fixCount > 6 && !truth.stopped && rng() < 1 - Math.exp(-baseProfile.canyonEnterProbPerSec * dtSec)) {
        canyonRemainingSec = baseProfile.canyonMeanDurationSec * (0.5 + rng());
      }

      const inCanyon = canyonRemainingSec > 0;

      // 2. Evolve slow multipath/atmospheric bias in METERS with rate-limited slew.
      // Because bias shifts smoothly at <= ~1-2 m/s while the vehicle drives ~8-12 m/s,
      // consecutive fixes always progress cleanly along the street instead of jumping randomly.
      const targetBiasRms = (inCanyon ? baseProfile.canyonBiasRmsMeters : baseProfile.biasRmsMeters) * accScale;
      const axisSigma = targetBiasRms / Math.SQRT2;
      const tauSec = truth.stopped ? baseProfile.biasCorrelationSec * 4 : baseProfile.biasCorrelationSec;
      const decay = Math.exp(-dtSec / tauSec);
      const innovation = Math.sqrt(Math.max(0, 1 - decay * decay)) * axisSigma;
      const nextBiasE = biasE * decay + gaussian() * innovation;
      const nextBiasN = biasN * decay + gaussian() * innovation;

      const maxStep = (truth.stopped ? 0.15 : inCanyon ? baseProfile.canyonMaxBiasSlewMps : baseProfile.maxBiasSlewMps) * dtSec;
      const dE = nextBiasE - biasE;
      const dN = nextBiasN - biasN;
      const dMag = Math.hypot(dE, dN);
      if (dMag > maxStep && dMag > 0) {
        biasE += (dE / dMag) * maxStep;
        biasN += (dN / dMag) * maxStep;
      } else {
        biasE = nextBiasE;
        biasN = nextBiasN;
      }
      // Cap total bias magnitude at ~2x RMS so drift stays realistic inside the area of location.
      const maxBiasMag = Math.max(4, targetBiasRms * 2.1);
      const biasMag = Math.hypot(biasE, biasN);
      if (biasMag > maxBiasMag) {
        biasE = (biasE / biasMag) * maxBiasMag;
        biasN = (biasN / biasMag) * maxBiasMag;
      }

      // 3. Evolve reported horizontal accuracy radius ("area of location") smoothly.
      const baseTargetAcc = inCanyon
        ? canyonMinAcc + rng() * (canyonMaxAcc - canyonMinAcc)
        : typicalAcc + gaussian() * ((maxAcc - minAcc) * 0.18);
      // Real phones conservatively inflate accuracy when actual error drifts out.
      const envelopeAcc = Math.hypot(biasE, biasN) * 1.25;
      const targetAcc = Math.max(baseTargetAcc, envelopeAcc);
      const accAlpha = 1 - Math.exp(-dtSec / 12);
      const accFloor = inCanyon ? canyonMinAcc * 0.85 : minAcc;
      const accCeil = inCanyon ? canyonMaxAcc : maxAcc;
      currentAccuracy = clamp(currentAccuracy + (targetAcc - currentAccuracy) * accAlpha, accFloor, accCeil);

      // 4. Determine whether this fix suffers a rare coarse cell/Wi-Fi fallback or teleport glitch.
      let regime: GpsRegime = truth.stopped ? 'stopped' : inCanyon ? 'canyon' : 'normal';
      let reportedAccuracy = currentAccuracy;
      let eastErr: number;
      let northErr: number;

      if (enableSpikes && fixCount > SPIKE_WARMUP_FIXES && coarseRemainingFixes > 0) {
        coarseRemainingFixes -= 1;
        regime = 'coarse-spike';
      } else if (enableSpikes && fixCount > SPIKE_WARMUP_FIXES && rng() < baseProfile.coarseSpikeProb) {
        regime = 'coarse-spike';
        coarseRemainingFixes = rng() < 0.3 ? 1 : 0;
      } else if (enableSpikes && fixCount > SPIKE_WARMUP_FIXES && !truth.stopped && rng() < baseProfile.teleportSpikeProb) {
        regime = 'teleport-spike';
      }

      if (regime === 'coarse-spike') {
        reportedAccuracy = 115 + rng() * 140;
        const angle = rng() * 2 * Math.PI;
        const jumpMeters = 55 + rng() * 80;
        eastErr = Math.cos(angle) * jumpMeters;
        northErr = Math.sin(angle) * jumpMeters;
      } else if (regime === 'teleport-spike') {
        reportedAccuracy = clamp(currentAccuracy * (0.9 + rng() * 0.3), minAcc, canyonMaxAcc);
        const angle = rng() * 2 * Math.PI;
        const jumpMeters = 80 + rng() * 60;
        eastErr = Math.cos(angle) * jumpMeters;
        northErr = Math.sin(angle) * jumpMeters;
      } else {
        const jitterRms = truth.stopped
          ? baseProfile.stoppedJitterRmsMeters
          : inCanyon
            ? baseProfile.canyonJitterRmsMeters
            : baseProfile.jitterRmsMeters;
        const jitterAxisSigma = jitterRms / Math.SQRT2;
        eastErr = biasE + gaussian() * jitterAxisSigma;
        northErr = biasN + gaussian() * jitterAxisSigma;
      }

      const reported = offsetLatLng(truth.pos, eastErr, northErr);
      const errorMeters = distanceMeters(truth.pos, reported);

      // 5. Realistic phone Doppler speed and speed-gated GPS course.
      let reportedSpeed: number;
      if (truth.stopped || regime === 'coarse-spike') {
        reportedSpeed = rng() < 0.8 ? 0 : Number((rng() * 0.3).toFixed(2));
      } else {
        const speedNoise = gaussian() * (inCanyon ? 0.45 : 0.28);
        reportedSpeed = Number(Math.max(0, truth.speedMps + speedNoise).toFixed(2));
      }

      let heading: number | null = null;
      if (!truth.stopped && regime !== 'coarse-spike' && reportedSpeed >= MIN_COURSE_SPEED_MPS) {
        // Real GNSS Doppler course is accurate even under position bias (~3-8 deg sigma while cruising).
        const speedFactor = clamp(5 / Math.max(reportedSpeed, 1.8), 0.5, 2.0);
        const canyonFactor = inCanyon ? 1.5 : 1.0;
        const headingSigmaDeg = 3.5 * speedFactor * canyonFactor;
        heading = Math.round(normalizeHeading(truth.bearing + gaussian() * headingSigmaDeg));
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
 * corner deceleration, and occasional traffic-light stops.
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
  // Start already rolling smoothly down the street so the first fixes progress right away.
  let currentSpeedMps = cruiseMps * 0.6;
  let totalDistanceMeters = 0;
  let lap = 1;
  let finished = false;
  let speedMoodFactor = 1;
  let stopHoldRemainingSec = 0;
  let stopCooldownSec = enableStops ? 55 + rng() * 40 : Number.POSITIVE_INFINITY;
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

      // Gentle organic variation in driver's cruising speed (±12%).
      speedMoodFactor = clamp(speedMoodFactor + (rng() * 2 - 1) * 0.03 * dtSec, 0.88, 1.12);

      if (enableStops) {
        if (stopHoldRemainingSec > 0) {
          stopHoldRemainingSec = Math.max(0, stopHoldRemainingSec - dtSec);
          currentSpeedMps = 0;
          if (stopHoldRemainingSec === 0) {
            stopCooldownSec = 55 + rng() * 45;
          }
          return snapshot();
        }
        if (brakingForStop) {
          currentSpeedMps = Math.max(0, currentSpeedMps - 2.6 * dtSec);
          advanceDistance(currentSpeedMps * dtSec);
          if (currentSpeedMps <= 0.15) {
            currentSpeedMps = 0;
            brakingForStop = false;
            stopHoldRemainingSec = 5 + rng() * 7;
          }
          return snapshot();
        }
        stopCooldownSec -= dtSec;
        if (stopCooldownSec <= 0) {
          brakingForStop = true;
        }
      }

      const turnDeg = upcomingTurnDegrees(path, segIndex, segOffset);
      const cornerFactor = turnDeg > 30 ? clamp(1 - ((turnDeg - 30) / 90) * 0.6, 0.38, 1) : 1;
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
