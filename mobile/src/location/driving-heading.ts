import { distanceMeters, type LatLng } from '../map/proximity.ts';
import { bearingDegrees, normalizeHeading, shortestAngleDelta } from './heading.ts';

/** Minimum GPS speed (m/s, ~7.2 km/h) to trust the device's reported GPS course directly. */
export const MIN_GPS_COURSE_SPEED_MPS = 2.0;
/** Minimum GPS displacement (meters) to derive a reliable True-North travel bearing when speed/course is absent. */
export const MIN_TRAVEL_DISPLACEMENT_METERS = 8;
/** Keep driving-aligned heading for this long after the last movement fix (absorbs brief stops/traffic). */
export const MOVING_HOLD_MS = 12_000;
/** Exponential moving average weight for learning the car/declination magnetometer bias. */
export const COMPASS_BIAS_ALPHA = 0.25;
/** Require at least 2 displacement segments (or >= 2.5 m/s GPS course) before learning compass bias. */
export const MIN_CALIBRATION_SEGMENTS = 2;

export type DriverPositionSample = LatLng & {
  heading?: number | null;
  speed?: number | null;
};

export type DrivingHeadingInput = {
  routeRoadHeading: number | null;
  streetRoadHeading: number | null;
  alignToRoute: boolean;
  rawCompass: number | null;
  movementHeading: number;
  nowMs: number;
};

export type ResolvedDrivingHeading = {
  heading: number;
  isDrivingAligned: boolean;
  calibratedCompass: number | null;
  travelHeading: number | null;
};

export type DrivingHeadingTracker = {
  onPosition(pos: DriverPositionSample | null, nowMs: number): void;
  calibrate(trueHeading: number, rawCompass: number | null): void;
  calibratedCompass(rawCompass: number | null): number | null;
  isMoving(nowMs: number): boolean;
  travelHeading(): number | null;
  resolve(input: DrivingHeadingInput): ResolvedDrivingHeading;
  reset(): void;
};

/**
 * Fuses True-North driving cues (active route bearing, snapped street bearing, and GPS travel
 * course) with the device's magnetometer, automatically calibrating out magnetic declination and
 * vehicle/mount hard-iron bias so the navigation arrow and map stay aligned straight along the road.
 */
export function createDrivingHeadingTracker(): DrivingHeadingTracker {
  let anchor: LatLng | null = null;
  let gpsCourse: number | null = null;
  let lastMovedAt: number | null = null;
  let movingSegments = 0;
  let compassBias: number | null = null;
  let positionSeq = 0;
  let lastCalibratedSeq = -1;

  function reset() {
    anchor = null;
    gpsCourse = null;
    lastMovedAt = null;
    movingSegments = 0;
    compassBias = null;
    positionSeq = 0;
    lastCalibratedSeq = -1;
  }

  function calibrate(trueHeading: number, rawCompass: number | null) {
    if (
      rawCompass === null ||
      !Number.isFinite(rawCompass) ||
      !Number.isFinite(trueHeading) ||
      movingSegments < MIN_CALIBRATION_SEGMENTS
    ) {
      return;
    }
    const error = shortestAngleDelta(rawCompass, normalizeHeading(trueHeading));
    if (compassBias === null) {
      compassBias = error;
    } else {
      compassBias = shortestAngleDelta(0, compassBias + shortestAngleDelta(compassBias, error) * COMPASS_BIAS_ALPHA);
    }
  }

  function calibrateOncePerFix(trueHeading: number, rawCompass: number | null) {
    if (lastCalibratedSeq === positionSeq) return;
    if (
      rawCompass === null ||
      !Number.isFinite(rawCompass) ||
      !Number.isFinite(trueHeading) ||
      movingSegments < MIN_CALIBRATION_SEGMENTS
    ) {
      return;
    }
    calibrate(trueHeading, rawCompass);
    lastCalibratedSeq = positionSeq;
  }

  function calibratedCompass(rawCompass: number | null): number | null {
    if (rawCompass === null || !Number.isFinite(rawCompass)) return null;
    if (compassBias === null) return normalizeHeading(rawCompass);
    return normalizeHeading(rawCompass + compassBias);
  }

  function isMoving(nowMs: number): boolean {
    return lastMovedAt !== null && nowMs - lastMovedAt <= MOVING_HOLD_MS;
  }

  return {
    reset,
    calibrate,
    calibratedCompass,
    isMoving,
    travelHeading() {
      return gpsCourse;
    },

    onPosition(pos, nowMs) {
      if (!pos) {
        reset();
        return;
      }
      positionSeq += 1;

      const speed =
        typeof pos.speed === 'number' && Number.isFinite(pos.speed) && pos.speed >= 0 ? pos.speed : null;
      const posHeading =
        typeof pos.heading === 'number' && Number.isFinite(pos.heading) && pos.heading >= 0 && pos.heading <= 360
          ? normalizeHeading(pos.heading)
          : null;

      const hasFastGpsCourse = speed !== null && speed >= MIN_GPS_COURSE_SPEED_MPS && posHeading !== null;
      let movedThisFix = false;

      if (hasFastGpsCourse) {
        gpsCourse = posHeading;
        lastMovedAt = nowMs;
        movedThisFix = true;
        movingSegments = Math.max(movingSegments + 1, speed >= 2.5 ? MIN_CALIBRATION_SEGMENTS : movingSegments + 1);
      }

      if (!anchor) {
        anchor = { lat: pos.lat, lng: pos.lng };
        return;
      }

      if (distanceMeters(anchor, pos) >= MIN_TRAVEL_DISPLACEMENT_METERS) {
        const segBearing = bearingDegrees(anchor, pos, MIN_TRAVEL_DISPLACEMENT_METERS);
        if (segBearing !== null) {
          if (!hasFastGpsCourse) {
            gpsCourse = segBearing;
          }
          lastMovedAt = nowMs;
          if (!movedThisFix) {
            movingSegments += 1;
          }
        }
        anchor = { lat: pos.lat, lng: pos.lng };
      }
    },

    resolve({ routeRoadHeading, streetRoadHeading, alignToRoute, rawCompass, movementHeading, nowMs }) {
      const moving = isMoving(nowMs);

      if (routeRoadHeading !== null) {
        if (moving) calibrateOncePerFix(routeRoadHeading, rawCompass);
        return {
          heading: normalizeHeading(routeRoadHeading),
          isDrivingAligned: true,
          calibratedCompass: calibratedCompass(rawCompass),
          travelHeading: gpsCourse,
        };
      }

      if (moving) {
        const driveH = streetRoadHeading ?? gpsCourse;
        if (driveH !== null) {
          calibrateOncePerFix(driveH, rawCompass);
          return {
            heading: normalizeHeading(driveH),
            isDrivingAligned: true,
            calibratedCompass: calibratedCompass(rawCompass),
            travelHeading: gpsCourse,
          };
        }
      }

      const calibrated = calibratedCompass(rawCompass);
      if (alignToRoute) {
        const heading = calibrated ?? streetRoadHeading ?? gpsCourse ?? movementHeading;
        return {
          heading: normalizeHeading(heading),
          isDrivingAligned: false,
          calibratedCompass: calibrated,
          travelHeading: gpsCourse,
        };
      }

      const heading = streetRoadHeading ?? gpsCourse ?? movementHeading;
      return {
        heading: normalizeHeading(heading),
        isDrivingAligned: false,
        calibratedCompass: calibrated,
        travelHeading: gpsCourse,
      };
    },
  };
}
