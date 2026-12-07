import { useEffect, useRef, useState } from 'react';
import { normalizeHeading, shortestAngleDelta } from './heading';

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/**
 * Smoothly interpolates a single compass angle (`[0, 360)`) along the shortest arc whenever
 * `target` changes. Stops its animation loop as soon as it reaches `target` (zero idle CPU).
 */
export function useSmoothedAngle(
  target: number | null,
  durationMs = 450,
  reduceMotion = false,
): number | null {
  const [shown, setShown] = useState<number | null>(target);
  const shownRef = useRef<number | null>(target);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    if (target === null) {
      shownRef.current = null;
      setShown(null);
      return;
    }
    const goal = normalizeHeading(target);
    const start = shownRef.current;
    if (start === null || reduceMotion || durationMs <= 0) {
      shownRef.current = goal;
      setShown(goal);
      return;
    }
    const delta = shortestAngleDelta(start, goal);
    if (Math.abs(delta) < 0.5) {
      shownRef.current = goal;
      setShown(goal);
      return;
    }

    const startedAt = Date.now();
    const step = () => {
      const t = Math.min(1, (Date.now() - startedAt) / durationMs);
      const next = normalizeHeading(start + delta * easeOutCubic(t));
      shownRef.current = next;
      setShown(next);
      frameRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    frameRef.current = requestAnimationFrame(step);

    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [target, durationMs, reduceMotion]);

  return shown;
}

type AngleTrack = {
  from: number;
  delta: number;
  goal: number;
  startedAt: number;
};

/**
 * Smoothly interpolates a map of remote passenger headings (`userId -> degrees | null`) in a
 * single shared `requestAnimationFrame` loop. Stops immediately once every passenger settles.
 */
export function useSmoothedHeadingMap(
  targets: Record<string, number | null>,
  durationMs = 500,
  reduceMotion = false,
): Record<string, number | null> {
  const [shown, setShown] = useState<Record<string, number | null>>(targets);
  const shownRef = useRef<Record<string, number | null>>(targets);
  const tracksRef = useRef<Map<string, AngleTrack>>(new Map());
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    const now = Date.now();
    const nextShown: Record<string, number | null> = {};
    const tracks = tracksRef.current;
    const activeIds = new Set(Object.keys(targets));

    for (const id of tracks.keys()) {
      if (!activeIds.has(id)) tracks.delete(id);
    }

    let needsImmediateSync = Object.keys(shownRef.current).length !== activeIds.size;

    for (const [id, rawTarget] of Object.entries(targets)) {
      if (rawTarget === null) {
        tracks.delete(id);
        nextShown[id] = null;
        if (shownRef.current[id] !== null) needsImmediateSync = true;
        continue;
      }
      const goal = normalizeHeading(rawTarget);
      const current = shownRef.current[id] ?? null;
      if (current === null || reduceMotion || durationMs <= 0) {
        tracks.delete(id);
        nextShown[id] = goal;
        if (current !== goal) needsImmediateSync = true;
        continue;
      }
      const delta = shortestAngleDelta(current, goal);
      if (Math.abs(delta) < 0.5) {
        tracks.delete(id);
        nextShown[id] = goal;
        if (current !== goal) needsImmediateSync = true;
        continue;
      }
      nextShown[id] = current;
      tracks.set(id, { from: current, delta, goal, startedAt: now });
    }

    if (needsImmediateSync) {
      shownRef.current = nextShown;
      setShown(nextShown);
    }

    if (tracks.size === 0) {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      return;
    }

    if (frameRef.current === null) {
      const step = () => {
        const tNow = Date.now();
        const updated: Record<string, number | null> = { ...shownRef.current };
        for (const [id, track] of tracksRef.current) {
          const t = Math.min(1, (tNow - track.startedAt) / durationMs);
          updated[id] = normalizeHeading(track.from + track.delta * easeOutCubic(t));
          if (t >= 1) {
            updated[id] = track.goal;
            tracksRef.current.delete(id);
          }
        }
        shownRef.current = updated;
        setShown(updated);
        frameRef.current = tracksRef.current.size > 0 ? requestAnimationFrame(step) : null;
      };
      frameRef.current = requestAnimationFrame(step);
    }
  }, [targets, durationMs, reduceMotion]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    },
    [],
  );

  return shown;
}
