import { Redirect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { errorMessage } from '../api/client';
import type { PassengerState } from '../api/types';
import { gpsJoinBlockMessage, isGpsReadyForJoin, requiresGpsToJoin } from '../location/gps-readiness';
import { useDeviceHeading } from '../location/use-device-heading';
import { DriverMap } from '../map/driver-map';
import { useDriverProximity } from '../map/use-driver-proximity';
import { prepareLocalNotifications } from '../notifications/local';
import { registerForPushNotifications } from '../notifications/push';
import { useNotificationPrompt, useTripStartedNotification } from '../notifications/use-trip-notifications';
import { useDriverLocation } from '../realtime/use-driver-location';
import { useOwnLocation } from '../realtime/use-own-location';
import { useTripState } from '../realtime/use-trip-state';
import { useAuthenticated, useSession } from '../session/session-context';
import { InstallAppButton } from '../ui/install-app-button';
import { formatTime12h } from '../ui/format-time';
import { motion } from '../ui/motion';
import { PrimaryButton } from '../ui/primary-button';
import { Greeting } from '../ui/greeting';
import { NextPickupBanner } from '../ui/next-pickup-banner';
import { RouteBanner } from '../ui/route-banner';
import { ScreenLayout } from '../ui/screen-layout';
import { colors, fonts } from '../ui/theme';

export default function PassengerRoute() {
  const { session, api } = useSession();
  if (!session || !api) return <Redirect href="/login" />;
  if (session.user.role !== 'passenger') return <Redirect href="/" />;
  return <PassengerScreen />;
}

function PassengerScreen() {
  const { session, api, signOut, refreshUser } = useAuthenticated();
  // No company selector here: a passenger belongs to one company and the server uses it.
  const { state, setState, connected, unavailable } = useTripState<PassengerState>(session.token, api, {
    onUnauthorized: signOut,
    onCompanyUnavailable: refreshUser,
  });
  const [busy, setBusy] = useState<'join' | 'leave' | null>(null);
  const [error, setError] = useState<string | null>(null);
  useTripStartedNotification(state);
  const syncWebPush = useCallback(() => {
    registerForPushNotifications()
      .then((pushToken) => (pushToken ? api.setPushToken(pushToken) : undefined))
      .catch(() => {});
  }, [api]);
  const notificationPrompt = useNotificationPrompt(syncWebPush);

  async function run(kind: 'join' | 'leave', action: () => Promise<unknown>) {
    setBusy(kind);
    setError(null);
    try {
      setState((await action()) as PassengerState);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  const trip = state?.activeTrip ?? null;
  const open = trip ? null : (state?.openRoute ?? null);
  const canJoin = trip !== null || open !== null;
  const joined = trip ? trip.joined : (open?.joined ?? false);
  const pickedUp = trip?.confirmed ?? false;
  // The map and both location feeds only matter while waiting to be picked up. Once on board the
  // driver socket and GPS are closed to save mobile data and battery. The passenger's position stays on the device.
  // Dropoff routes have no map or GPS at all, only pickup routes do.
  // Before joining a pickup route, we also verify GPS is active and delivering a valid fix.
  const joinRoute = trip?.route ?? open?.route ?? null;
  const needsGpsToJoin = canJoin && !joined && requiresGpsToJoin(joinRoute?.kind);
  const waitingForPickup = joined && !pickedUp && trip !== null && trip.route.kind === 'pickup';
  const ownLocation = useOwnLocation(waitingForPickup || needsGpsToJoin);
  const gpsReady = !needsGpsToJoin || isGpsReadyForJoin(ownLocation);
  const ownHeading = useDeviceHeading(waitingForPickup);
  const driverLocation = useDriverLocation(session.token, waitingForPickup, ownLocation.position, ownHeading);
  const proximity = useDriverProximity(
    waitingForPickup ? driverLocation.position : null,
    ownLocation.position,
    trip?.id ?? null,
  );
  const isNextPickup = waitingForPickup && driverLocation.isNext;

  const route = trip?.route ?? open?.route ?? state?.nextRoute ?? null;

  const status = unavailable
    ? 'Tu cuenta todavía no está asignada a una empresa. Avísale al administrador.'
    : !state
      ? 'Cargando…'
      : open && joined
        ? 'Asistencia confirmada. Te avisaremos cuando el chofer inicie la ruta.'
        : open
          ? 'Ya puedes confirmar tu asistencia. Te avisaremos cuando el chofer inicie la ruta.'
          : !trip
            ? route?.opensAt
              ? `Podrás confirmar desde las ${formatTime12h(route.opensAt)}. Te avisaremos cuando el chofer inicie la ruta.`
              : 'Te avisaremos cuando el chofer inicie la ruta.'
            : pickedUp
              ? 'El chofer confirmó tu parada. ¡Buen viaje!'
              : joined && proximity.near
                ? '¡El chofer está a menos de 200 m!'
                : joined
                  ? 'El chofer ya te ve en su lista.'
                  : 'Si no vas a usar el transporte, no necesitas hacer nada.';

  return (
    <ScreenLayout
      // A started or finished trip replays the entrance animation while the app is open.
      contentKey={!state ? 'loading' : (trip?.id ?? (open ? `open-${open.routeId}` : 'idle'))}
      // Fullscreen light foreground when showing the live GPS map; otherwise the sheet hugs its content.
      sheet={waitingForPickup ? 'fullscreen' : 'content'}
      headerAlign="bottom"
      onSignOut={signOut}
      connected={connected}
      header={
        waitingForPickup ? undefined : (
          <>
            <Greeting name={session.user.name} />
            <Animated.Text key={status} entering={motion.textEnter} style={styles.status}>
              {status}
            </Animated.Text>
          </>
        )
      }
      footer={
        state && (
          <>
            <PrimaryButton
              label={pickedUp
                  ? (trip?.route.kind === 'pickup' ? '¡Ya a bordo!' : '¡En parada!')
                  : joined ? 'Confirmado' : 'Usaré el transporte'}
              onPress={() => {
                if (!gpsReady) return;
                // Browsers only allow asking for notification permission from a tap like this one.
                prepareLocalNotifications()
                  .then(() => syncWebPush())
                  .catch(() => {});
                run('join', api.joinTrip);
              }}
              disabled={!canJoin || joined || !gpsReady}
              loading={busy === 'join'}
            />
            {joined && !pickedUp && (
              <Animated.View entering={motion.textEnter}>
                <Pressable
                  onPress={() => run('leave', api.leaveTrip)}
                  disabled={busy !== null}
                  hitSlop={10}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.cancel, pressed && styles.cancelPressed]}
                >
                  {busy === 'leave' ? (
                    <ActivityIndicator color={colors.disabledText} size="small" />
                  ) : (
                    <Text style={styles.cancelLabel}>Ya no lo usaré</Text>
                  )}
                </Pressable>
              </Animated.View>
            )}
          </>
        )
      }
    >
      {!state ? (
        // Nothing to load while the account has no company; the header explains it.
        !unavailable && <ActivityIndicator color={colors.primary} />
      ) : waitingForPickup ? (
        <View style={styles.mapScreen}>
          <View style={styles.mapHeader}>
            <Text style={styles.mapRouteTitle} numberOfLines={1}>
              Ruta: {route?.name ?? '—'}
            </Text>
            <Animated.Text
              key={status}
              entering={motion.textEnter}
              style={[styles.mapStatus, proximity.near && styles.mapStatusNear]}
              numberOfLines={2}
            >
              {status}
            </Animated.Text>
          </View>
          {isNextPickup && (
            <NextPickupBanner
              eta={driverLocation.eta}
              near={proximity.near}
              stale={driverLocation.stale}
              onRequestEta={driverLocation.requestEta}
            />
          )}
          <Animated.View entering={motion.sheetEnter} style={styles.mapFill}>
            <DriverMap
              position={driverLocation.position}
              stale={driverLocation.stale}
              near={proximity.near}
              self={ownLocation.position}
              selfHeading={ownHeading}
              height="fill"
            />
          </Animated.View>
          {(!ownLocation.position || ownLocation.issue !== null) && (
            <View
              style={styles.locationBanner}
              accessibilityRole={ownLocation.denied || ownLocation.issue !== null ? 'alert' : undefined}
            >
              <Text style={styles.locationBannerText}>
                {ownLocation.hint ??
                  (ownLocation.denied
                    ? 'Activa tu ubicación para saber cuándo está cerca el chofer.'
                    : 'Buscando tu ubicación… (si el navegador lo pregunta, permite el acceso)')}
              </Text>
              {(ownLocation.denied || ownLocation.issue === 'signal-lost') && (
                <Pressable
                  onPress={ownLocation.retry}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.retryBtn, pressed && styles.retryBtnPressed]}
                >
                  <Text style={styles.retryBtnLabel}>Reintentar</Text>
                </Pressable>
              )}
            </View>
          )}
          {/* Temporary GPS debug banner (uncomment to diagnose Safari/PWA geolocation):
          {ownLocation.debug && (
            <View style={styles.debugBanner}>
              <Text selectable style={styles.debugBannerText}>
                {ownLocation.debug}
              </Text>
            </View>
          )}
          */}
          {error && (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          )}
          <InstallAppButton />
        </View>
      ) : (
        <View>
          <Text style={styles.caption}>
            {trip ? 'Ruta en curso:' : open ? 'Ruta abierta:' : route ? 'Próxima ruta:' : 'Tu empresa todavía no tiene rutas.'}
          </Text>
          <View style={styles.banner}>
            <RouteBanner
              label={route?.name ?? '—'}
              highlighted={canJoin && !joined && gpsReady}
              size="large"
            />
          </View>
          {needsGpsToJoin && !gpsReady && (
            <View
              style={styles.locationBanner}
              accessibilityRole={ownLocation.denied || ownLocation.issue !== null ? 'alert' : undefined}
            >
              <Text style={styles.locationBannerText}>{gpsJoinBlockMessage(ownLocation)}</Text>
              {(ownLocation.denied || ownLocation.issue === 'signal-lost') && (
                <Pressable
                  onPress={ownLocation.retry}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.retryBtn, pressed && styles.retryBtnPressed]}
                >
                  <Text style={styles.retryBtnLabel}>Reintentar GPS</Text>
                </Pressable>
              )}
            </View>
          )}
          {notificationPrompt.canAsk && !joined && (
            <Pressable
              onPress={notificationPrompt.ask}
              hitSlop={10}
              accessibilityRole="button"
              style={({ pressed }) => [styles.cancel, styles.notify, pressed && styles.cancelPressed]}
            >
              <Text style={styles.cancelLabel}>Activar avisos de ruta</Text>
            </Pressable>
          )}
          {/* Temporary GPS debug banner (uncomment to diagnose Safari/PWA geolocation):
          {ownLocation.debug && (
            <View style={styles.debugBanner}>
              <Text selectable style={styles.debugBannerText}>
                {ownLocation.debug}
              </Text>
            </View>
          )}
          */}
          {error && (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          )}
          <InstallAppButton />
        </View>
      )}
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  // Translucency lives in the color: the entering animation owns opacity.
  status: { fontFamily: fonts.regular, fontSize: 15, color: 'rgba(234, 240, 241, 0.85)', marginTop: 8 },
  caption: { fontFamily: fonts.regular, fontSize: 22, color: colors.dark },
  banner: { marginTop: 14, marginLeft: -8 },
  mapScreen: { flex: 1 },
  mapHeader: { paddingHorizontal: 4, marginBottom: 6, gap: 2 },
  mapRouteTitle: { fontFamily: fonts.bold, fontSize: 17, color: colors.dark },
  mapStatus: { fontFamily: fonts.regular, fontSize: 13, color: colors.disabledText },
  mapStatusNear: { fontFamily: fonts.bold, color: colors.primary },
  mapFill: { flex: 1 },
  locationBanner: {
    backgroundColor: colors.accent,
    borderWidth: 1.5,
    borderColor: 'rgba(34, 57, 58, 0.2)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginTop: 8,
  },
  locationBannerText: {
    fontFamily: fonts.bold,
    fontSize: 13,
    color: colors.dark,
    textAlign: 'center',
    lineHeight: 18,
  },
  retryBtn: {
    alignSelf: 'center',
    marginTop: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.dark,
  },
  retryBtnPressed: { opacity: 0.8 },
  retryBtnLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    color: colors.white,
  },
  debugBanner: {
    backgroundColor: 'rgba(18, 28, 30, 0.92)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 6,
  },
  debugBannerText: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: '#A7F3D0',
    lineHeight: 15,
  },
  cancel: {
    alignSelf: 'center',
    marginTop: 12,
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.disabled,
    minHeight: 36,
    justifyContent: 'center',
  },
  cancelPressed: { backgroundColor: colors.disabled },
  notify: { marginTop: 20 },
  cancelLabel: { fontFamily: fonts.regular, fontSize: 13, color: colors.disabledText },
  error: { fontFamily: fonts.regular, fontSize: 14, color: colors.danger, marginTop: 20, textAlign: 'center' },
});
