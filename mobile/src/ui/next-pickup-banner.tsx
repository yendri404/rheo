import { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import {
  applyServerEta,
  evaluatePickupEta,
  formatCountdown,
  INITIAL_PICKUP_ETA,
  markEtaRequested,
  type PickupEtaState,
  type ServerEtaUpdate,
} from '../realtime/pickup-eta';
import { COLOR_TRANSITION_MS, motion } from './motion';
import { colors, fonts } from './theme';

type Props = {
  eta: ServerEtaUpdate | null;
  near: boolean;
  stale: boolean;
  onRequestEta: () => void;
};

/**
 * Displays the next-pickup banner with a live `MM:SS` countdown.
 * Transitions to the map border's yellow (`colors.accent`) only when both remaining time <= 60 s
 * and `near` (< 200 m) hold, and asks the server for a fresh ETA when reaching 00:00.
 */
export function NextPickupBanner({ eta, near, stale, onRequestEta }: Props) {
  const [etaState, setEtaState] = useState<PickupEtaState>(INITIAL_PICKUP_ETA);
  const [now, setNow] = useState(() => Date.now());
  const onRequestEtaRef = useRef(onRequestEta);
  onRequestEtaRef.current = onRequestEta;

  useEffect(() => {
    const currentNow = Date.now();
    setEtaState((prev) => applyServerEta(prev, eta, currentNow));
    setNow(currentNow);
  }, [eta]);

  const hasTimer = etaState.targetTimeMs !== null && !stale;
  useEffect(() => {
    if (!hasTimer) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') setNow(Date.now());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [hasTimer]);

  const view = evaluatePickupEta(etaState, now, near, stale);

  useEffect(() => {
    if (!view.shouldRequestEta) return;
    const requestedAt = Date.now();
    setEtaState((prev) => markEtaRequested(prev, requestedAt));
    setNow(requestedAt);
    onRequestEtaRef.current();
  }, [view.shouldRequestEta]);

  const progress = useSharedValue(view.warnYellow ? 1 : 0);
  useEffect(() => {
    progress.value = withTiming(view.warnYellow ? 1 : 0, { duration: COLOR_TRANSITION_MS });
  }, [view.warnYellow, progress]);

  const containerAnim = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.value, [0, 1], ['rgba(45, 134, 101, 0.12)', colors.accent]),
    borderColor: interpolateColor(progress.value, [0, 1], ['rgba(45, 134, 101, 0.3)', colors.accent]),
  }));

  const textAnim = useAnimatedStyle(() => ({
    color: interpolateColor(progress.value, [0, 1], [colors.primary, colors.dark]),
  }));

  const label =
    view.mode === 'counting'
      ? `Eres el próximo · ${formatCountdown(view.remainingSeconds ?? 0)}`
      : view.mode === 'refreshing'
        ? 'Eres el próximo · 00:00 · Actualizando…'
        : view.mode === 'arriving'
          ? 'Eres el próximo · 00:00 · Llegando'
          : 'Eres el próximo';

  return (
    <Animated.View entering={motion.textEnter}>
      <Animated.View style={[styles.banner, containerAnim]}>
        <Animated.Text style={[styles.text, textAnim]} numberOfLines={1}>
          {label}
        </Animated.Text>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginBottom: 8,
  },
  text: {
    fontFamily: fonts.bold,
    fontSize: 13,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
});
