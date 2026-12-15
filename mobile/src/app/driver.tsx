import { Redirect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { errorMessage } from '../api/client';
import type { Company, DriverPassenger, DriverState, DriverTrip, RouteOption } from '../api/types';
import { useSelectedCompany } from '../companies/use-selected-company';
import { useLocalDriverPosition, type LocalDriverPosition } from '../location/driver-position-store';
import { createGpsFixFilter } from '../location/gps-filter';
import { useDeviceHeading } from '../location/use-device-heading';
import { useDriverTracking } from '../location/use-driver-tracking';
import { PassengersMap, type PassengerMarker } from '../map/passengers-map';
import { passengersToAutoConfirm } from '../map/proximity';
import { usePassengerLocations, type RemoteDriverPosition } from '../realtime/use-passenger-locations';
import { useTripState } from '../realtime/use-trip-state';
import { saveTripPdf } from '../reports/save-trip-pdf';
import { useAuthenticated, useSession } from '../session/session-context';
import { Checkmark } from '../ui/checkmark';
import { CompanySelect } from '../ui/company-select';
import { useConfirm } from '../ui/confirm-dialog';
import { formatTime12h } from '../ui/format-time';
import { Greeting } from '../ui/greeting';
import { motion } from '../ui/motion';
import { PassengerRow } from '../ui/passenger-row';
import { PrimaryButton } from '../ui/primary-button';
import { RouteSelect } from '../ui/route-select';
import { ScreenLayout, ScreenTopBar } from '../ui/screen-layout';
import { colors, fonts } from '../ui/theme';

export default function DriverRoute() {
  const { session, api } = useSession();
  if (!session || !api) return <Redirect href="/login" />;
  if (session.user.role !== 'driver') return <Redirect href="/" />;
  return <DriverScreen />;
}

/** Resolves which of the driver's companies is on screen; everything below it belongs to that company. */
function DriverScreen() {
  const { session, signOut, refreshUser } = useAuthenticated();
  const { companies } = session.user;
  const { company, ready, select } = useSelectedCompany(companies);

  if (!ready) {
    return (
      <ScreenLayout contentKey="loading" headerAlign="bottom" header={<Text style={styles.headerCaption}>Cargando…</Text>} onSignOut={signOut}>
        <ActivityIndicator color={colors.primary} />
      </ScreenLayout>
    );
  }
  if (!company) {
    return (
      <ScreenLayout
        contentKey="no-company"
        sheet="content"
        headerAlign="bottom"
        header={<Greeting name={session.user.name} />}
        onSignOut={signOut}
        footer={<PrimaryButton label="Volver a comprobar" onPress={refreshUser} />}
      >
        <Text style={styles.caption}>Tu cuenta todavía no está asignada a una empresa.</Text>
        <Text style={styles.notice}>Pídele al administrador que te registre en una para ver sus rutas.</Text>
      </ScreenLayout>
    );
  }
  // Keyed by company: switching starts from a clean screen instead of showing the previous company's trip.
  return <CompanyTrips key={company.id} company={company} companies={companies} onSelectCompany={select} />;
}

type CompanyTripsProps = { company: Company; companies: Company[]; onSelectCompany: (companyId: string) => void };

function CompanyTrips({ company, companies, onSelectCompany }: CompanyTripsProps) {
  const { session, api, signOut, refreshUser } = useAuthenticated();
  const { state, setState, connected, unavailable } = useTripState<DriverState>(session.token, api, {
    onUnauthorized: signOut,
    companyId: company.id,
    // Removed from this company while the app was open: the refreshed profile moves the driver to another one.
    onCompanyUnavailable: refreshUser,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [justFinishedTripId, setJustFinishedTripId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [savedPdf, setSavedPdf] = useState(false);
  // Inline instead of Alert.alert, which is a no-op on web.
  const [error, setError] = useState<string | null>(null);
  // The route the driver wants to run next — defaults to the cyclic nextRoute, overridable via dropdown.
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  // Only pickup routes share GPS; passengers of dropoff routes have no map.
  const isPickupTrip = state?.activeTrip?.route.kind === 'pickup';
  const [remoteDriverPosition, setRemoteDriverPosition] = useState<RemoteDriverPosition | null>(null);
  const remoteTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const simulatedGpsFilterRef = useRef(createGpsFixFilter());
  // Simulated driver feeds (simulate-pickup / simulate-driver / simulate-street-snap, tagged `simulated: true`)
  // take priority over device GPS while active, pass through the same GPS fix filter as a real phone, and
  // expire after 15 s of silence. Normal replayed positions from the driver's own session NEVER disable real device GPS.
  const handleRemoteDriverPosition = useCallback((pos: RemoteDriverPosition | null) => {
    clearTimeout(remoteTimerRef.current);
    remoteTimerRef.current = undefined;
    if (!pos?.simulated) {
      simulatedGpsFilterRef.current.reset();
      setRemoteDriverPosition(pos);
      return;
    }
    remoteTimerRef.current = setTimeout(() => {
      simulatedGpsFilterRef.current.reset();
      setRemoteDriverPosition((prev) => (prev?.simulated ? null : prev));
    }, 15_000);
    const filtered = simulatedGpsFilterRef.current.push({
      lat: pos.lat,
      lng: pos.lng,
      heading: pos.heading,
      accuracy: pos.accuracy ?? null,
      speed: pos.speed ?? null,
      at: Date.now(),
    });
    if (filtered.action === 'reject-spike' || filtered.action === 'hold-stationary') return;
    setRemoteDriverPosition({
      lat: filtered.fix.lat,
      lng: filtered.fix.lng,
      heading: filtered.fix.heading,
      accuracy: filtered.fix.accuracy,
      speed: filtered.fix.speed ?? null,
      simulated: true,
    });
  }, []);
  useEffect(() => () => clearTimeout(remoteTimerRef.current), []);
  const isSimulatedActive = remoteDriverPosition?.simulated === true;
  const tracking = useDriverTracking(isPickupTrip && !isSimulatedActive);
  const deviceHeading = useDeviceHeading(isPickupTrip && !isSimulatedActive);
  const localDriverPosition = useLocalDriverPosition();
  const [routePose, setRoutePose] = useState<{ position: { lat: number; lng: number } | null; heading: number | null }>({
    position: null,
    heading: null,
  });
  const [targetPassengerId, setTargetPassengerId] = useState<string | null>(null);
  // Simulated script has strict priority; otherwise prefer local device GPS and fall back to remote position.
  const driverPosition = isSimulatedActive ? remoteDriverPosition : (localDriverPosition ?? remoteDriverPosition);
  const fallbackDriverHeading = isSimulatedActive
    ? (remoteDriverPosition?.heading ?? null)
    : (deviceHeading ?? driverPosition?.heading ?? null);
  // Prefer the active road direction from the route polyline; fall back to compass/GPS heading when off-route.
  const driverHeading = routePose.heading ?? fallbackDriverHeading;
  // Relay the road-snapped position to passengers when on-route (only while local GPS is active and no simulator is driving).
  const relayedDriverPosition = !isSimulatedActive && localDriverPosition ? (routePose.position ?? localDriverPosition) : null;
  const passengerLocations = usePassengerLocations(
    session.token,
    state?.activeTrip?.id ?? null,
    isPickupTrip,
    relayedDriverPosition,
    handleRemoteDriverPosition,
    driverHeading,
    targetPassengerId,
  );
  const autoConfirmInFlightRef = useRef<Set<string>>(new Set());
  const setStateRef = useRef(setState);
  setStateRef.current = setState;

  const activeTrip = state?.activeTrip ?? null;
  const waitingMarkers = useMemo<PassengerMarker[]>(() => {
    if (!activeTrip || activeTrip.route.kind !== 'pickup') return [];
    const markers: PassengerMarker[] = [];
    for (const passenger of activeTrip.passengers) {
      if (passenger.confirmed) continue;
      const loc = passengerLocations[passenger.userId];
      if (loc) {
        markers.push({
          userId: passenger.userId,
          name: passenger.name,
          lat: loc.lat,
          lng: loc.lng,
          heading: loc.heading,
        });
      }
    }
    return markers;
  }, [activeTrip, passengerLocations]);

  // Automatically confirm each waiting passenger when the driver gets within 3 meters.
  useEffect(() => {
    if (!activeTrip || activeTrip.route.kind !== 'pickup') {
      autoConfirmInFlightRef.current.clear();
      return;
    }
    const due = passengersToAutoConfirm(driverPosition, activeTrip.passengers, passengerLocations, autoConfirmInFlightRef.current);
    for (const userId of due) {
      autoConfirmInFlightRef.current.add(userId);
      api
        .confirmStop(userId, company.id)
        .then((next) => {
          setStateRef.current(next as DriverState);
        })
        .catch(() => {
          autoConfirmInFlightRef.current.delete(userId);
        });
    }
  }, [activeTrip, driverPosition, passengerLocations, api, company.id]);

  async function run(key: string, action: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      setState((await action()) as DriverState);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  }

  const { confirm, dialog } = useConfirm();

  async function startTrip(route: RouteOption, routeId?: string) {
    const count = route.confirmedPassengers.length;
    const ok = await confirm({
      title: `¿Empezar la ruta ${route.name}?`,
      message: `Todos los pasajeros de ${company.name} recibirán una notificación de que iniciaste el recorrido.`,
      ...(count > 0
        ? { details: [`${count} ${count === 1 ? 'pasajero ya confirmado' : 'pasajeros ya confirmados'}`] }
        : {}),
      confirmLabel: 'Empezar',
    });
    if (ok) {
      await run('start', () => api.startTrip(company.id, routeId));
      // Reset to cyclic default after starting so the next start follows rotation again.
      setSelectedRouteId(null);
    }
  }

  async function confirmStop(passenger: DriverPassenger) {
    const ok = await confirm({
      title: `¿Confirmar parada de ${passenger.name}?`,
      // Pickup routes collect passengers; dropoff routes take them to their destination.
      message:
        state?.activeTrip?.route.kind === 'pickup'
          ? 'Confírmala solo cuando el pasajero ya esté a bordo. No se puede deshacer.'
          : 'Confírmala solo cuando el pasajero ya haya llegado a su destino. No se puede deshacer.',
      details: [passenger.address || 'Sin dirección'],
      confirmLabel: 'Confirmar',
    });
    if (ok) await run(passenger.userId, () => api.confirmStop(passenger.userId, company.id));
  }

  async function finishTrip(trip: DriverTrip) {
    const ok = await confirm({
      title: `¿Terminar la ruta ${trip.route.name}?`,
      message: 'Verifica el resumen antes de terminar. No se puede deshacer.',
      details: [
        `${trip.route.kind === 'pickup' ? 'Pasajeros recogidos' : 'Pasajeros dejados en destino'}: ${trip.passengers.length}`,
        ...(state?.nextRoute ? [`Siguiente ruta: ${state.nextRoute.name}`] : []),
      ],
      confirmLabel: 'Terminar',
    });
    if (!ok) return;
    await run('finish', async () => {
      const next = await api.finishTrip(company.id);
      setSavedPdf(false);
      setJustFinishedTripId(trip.id);
      return next;
    });
  }

  async function exportReport(tripId: string) {
    setExporting(true);
    setError(null);
    setSavedPdf(false);
    try {
      const pdf = await api.tripReportPdf(tripId);
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
      const result = await saveTripPdf(pdf, `lista-pasajeros-${timestamp}.pdf`);
      if (result === 'saved') setSavedPdf(true);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setExporting(false);
    }
  }

  async function askSignOut() {
    const ok = await confirm({
      title: '¿Cerrar sesión?',
      message: state?.activeTrip ? 'Hay una ruta en curso. Seguirá activa y podrás retomarla al volver a entrar.' : undefined,
      confirmLabel: 'Cerrar sesión',
    });
    if (ok) await signOut();
  }

  const errorBanner = error && (
    <Text style={styles.error} accessibilityRole="alert">
      {error}
    </Text>
  );

  if (justFinishedTripId) {
    return (
      // Mockup: big white check on the green background, short sheet with the message and "Ok".
      <ScreenLayout
        contentKey="finished"
        sheet="content"
        headerAlign="center"
        header={
          <Animated.View entering={motion.pop} style={styles.finishedIcon} accessibilityLabel="Ruta completada">
            <Checkmark size={72} strokeWidth={7} color={colors.background} />
          </Animated.View>
        }
        footer={
          <View style={styles.finishedFooter}>
            <Pressable
              onPress={() => exportReport(justFinishedTripId)}
              disabled={exporting}
              accessibilityRole="button"
              style={({ pressed }) => [styles.exportBtn, pressed && styles.exportBtnPressed]}
            >
              {exporting ? (
                <ActivityIndicator color={colors.primary} size="small" />
              ) : (
                <Text style={styles.exportBtnLabel}>Exportar lista de pasajeros</Text>
              )}
            </Pressable>
            <PrimaryButton
              label="Ok"
              onPress={() => {
                setSavedPdf(false);
                setJustFinishedTripId(null);
              }}
            />
          </View>
        }
      >
        <Text style={styles.finishedText}>Carrera finalizada</Text>
        {savedPdf && <Text style={styles.savedNotice}>PDF guardado correctamente.</Text>}
        {errorBanner}
      </ScreenLayout>
    );
  }

  const companySelect = (
    <CompanySelect
      companies={companies}
      selected={company}
      onSelect={onSelectCompany}
      // The phone shares its GPS with the route on screen, so the driver stays with it until it ends.
      lockedReason={state?.activeTrip ? 'Hay una ruta en curso. Termínala para cambiar de empresa.' : undefined}
    />
  );

  if (!state) {
    return (
      <ScreenLayout
        contentKey="loading"
        headerAlign="bottom"
        header={<Text style={styles.headerCaption}>{unavailable ? 'Sin acceso a esta empresa' : 'Cargando…'}</Text>}
        onSignOut={signOut}
        topStart={companySelect}
        connected={connected}
      >
        {unavailable ? (
          <Text style={styles.notice}>Ya no estás registrado en {company.name}. Elige otra empresa.</Text>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
      </ScreenLayout>
    );
  }

  const trip = state.activeTrip;
  const nextRoute = state.nextRoute;
  const allRoutes = state.routes;

  // Resolve which route is actually selected: the driver's override if set and still valid, else the open route, else the cyclic next.
  const selectedRoute: RouteOption | null =
    (selectedRouteId ? allRoutes.find((r) => r.id === selectedRouteId) : null) ??
    (state.openRoute ? allRoutes.find((r) => r.id === state.openRoute!.routeId) : null) ??
    (nextRoute && allRoutes.find((r) => r.name === nextRoute.name && r.kind === nextRoute.kind)) ??
    allRoutes[0] ??
    null;

  if (!trip) {
    return (
      // Mockup: the green area stays empty (reserved for future illustrations); the sheet hugs its content.
      <ScreenLayout
        contentKey="home"
        sheet="content"
        driftingDots
        headerAlign="bottom"
        header={<Greeting name={session.user.name} />}
        onSignOut={askSignOut}
        topStart={companySelect}
        connected={connected}
        footer={
          <PrimaryButton
            label="Empezar nueva carrera"
            loading={busy === 'start'}
            disabled={!selectedRoute}
            onPress={() => selectedRoute && startTrip(selectedRoute, selectedRoute.id)}
          />
        }
      >
        <Text style={styles.caption}>{selectedRoute ? 'Ruta a ejecutar:' : `${company.name} todavía no tiene rutas.`}</Text>
        {selectedRoute && (
          <>
            <RouteSelect
              routes={allRoutes}
              selected={selectedRoute}
              onSelect={(r) => setSelectedRouteId(r.id)}
            />
            {selectedRoute.confirmedPassengers.length > 0 ? (
              <View style={styles.preConfirmed}>
                <Text style={styles.preConfirmedTitle}>
                  Confirmados ({selectedRoute.confirmedPassengers.length})
                </Text>
                {selectedRoute.confirmedPassengers.map((p) => (
                  <View key={p.userId} style={styles.preConfirmedRow}>
                    <Text style={styles.preConfirmedName} numberOfLines={1}>{p.name}</Text>
                    <Text style={styles.preConfirmedAddress} numberOfLines={1}>{p.address || 'Sin dirección'}</Text>
                  </View>
                ))}
              </View>
            ) : state.openRoute?.routeId === selectedRoute.id ? (
              <Text style={styles.preConfirmedEmpty}>Ruta abierta · Ningún pasajero confirmado todavía.</Text>
            ) : selectedRoute.opensAt ? (
              <Text style={styles.preConfirmedEmpty}>
                Se abre para pasajeros a las {formatTime12h(selectedRoute.opensAt)}.
              </Text>
            ) : null}
          </>
        )}
        {!selectedRoute && (
          <Text style={styles.nextRoute} numberOfLines={1} adjustsFontSizeToFit>{'—'}</Text>
        )}
        {errorBanner}
        {dialog}
      </ScreenLayout>
    );
  }

  const pending = trip.passengers.filter((passenger) => !passenger.confirmed).length;
  const status =
    trip.passengers.length === 0
      ? 'Esperando pasajeros…'
      : pending === 0
        ? 'Todas las paradas confirmadas'
        : `${pending} de ${trip.passengers.length} paradas pendientes`;

  if (isPickupTrip) {
    return (
      <View style={styles.fullBleedRoot}>
        <StatusBar style="dark" />
        <PassengersMap
          driverPosition={driverPosition}
          driverHeading={fallbackDriverHeading}
          onRoutePoseChange={setRoutePose}
          onTargetPassengerChange={setTargetPassengerId}
          passengers={waitingMarkers}
          height="fill"
          fullBleed
          fetchRoute={api.drivingRoute}
          topOverlay={
            <>
              <ScreenTopBar topStart={companySelect} connected={connected} onSignOut={askSignOut} floating />
              <View style={styles.mapHeaderCard} pointerEvents="none">
                <Text style={styles.mapRouteTitle} numberOfLines={1}>
                  Ruta: {trip.route.name}
                </Text>
                <Animated.Text key={status} entering={motion.textEnter} style={styles.mapStatus} numberOfLines={1}>
                  {status}
                </Animated.Text>
              </View>
              {error && (
                <Text style={styles.mapErrorCard} accessibilityRole="alert">
                  {error}
                </Text>
              )}
              {!isSimulatedActive && (tracking.mode === 'denied' || tracking.issue !== null) && (
                <View style={styles.mapLocationAlert} accessibilityRole="alert">
                  <Text style={styles.mapLocationAlertText}>
                    {tracking.hint ?? 'Activa la ubicación para ver el mapa y confirmar paradas automáticamente.'}
                  </Text>
                  {(tracking.mode === 'denied' || tracking.issue === 'signal-lost') && (
                    <Pressable
                      onPress={tracking.retry}
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.retryBtn, pressed && styles.retryBtnPressed]}
                    >
                      <Text style={styles.retryBtnLabel}>Reintentar</Text>
                    </Pressable>
                  )}
                </View>
              )}
              {!isSimulatedActive && tracking.mode === 'foreground' && tracking.issue === null && (
                <Text style={styles.mapNoticeCard}>Tu ubicación solo se comparte mientras la app está abierta.</Text>
              )}
            </>
          }
          bottomAction={
            <PrimaryButton
              label="Terminar ruta"
              disabled={!trip.canFinish}
              loading={busy === 'finish'}
              onPress={() => finishTrip(trip)}
            />
          }
        />
        {dialog}
      </View>
    );
  }

  return (
    <ScreenLayout
      contentKey={trip.id}
      sheet="fill"
      headerAlign="bottom"
      onSignOut={askSignOut}
      topStart={companySelect}
      connected={connected}
      header={
        <>
          <Text style={styles.headerCaption}>Ruta:</Text>
          <Text style={styles.headerTitle} numberOfLines={1} adjustsFontSizeToFit>
            {trip.route.name}
          </Text>
          {/* Re-keyed so each count change fades in instead of snapping. */}
          <Animated.Text key={status} entering={motion.textEnter} style={styles.headerStatus}>
            {status}
          </Animated.Text>
        </>
      }
      footer={
        <PrimaryButton
          label="Terminar ruta"
          disabled={!trip.canFinish}
          loading={busy === 'finish'}
          onPress={() => finishTrip(trip)}
        />
      }
    >
      {errorBanner}
      {trip.passengers.length === 0 ? (
        <Animated.Text entering={motion.textEnter} style={styles.empty}>
          Los pasajeros aparecerán aquí en cuanto se anoten.
        </Animated.Text>
      ) : (
        trip.passengers.map((item) => (
          <Animated.View key={item.userId} entering={motion.rowEnter} exiting={motion.rowExit} layout={motion.rowLayout}>
            <PassengerRow
              name={item.name}
              address={item.address}
              confirmed={item.confirmed}
              loading={busy === item.userId}
              onConfirm={() => confirmStop(item)}
            />
          </Animated.View>
        ))
      )}
      {dialog}
    </ScreenLayout>
  );
}

const styles = StyleSheet.create({
  headerCaption: { fontFamily: fonts.regular, fontSize: 20, color: colors.white, marginTop: 24 },
  headerTitle: { fontFamily: fonts.regular, fontSize: 40, color: colors.background },
  // Translucency lives in the color: the entering animation owns opacity.
  headerStatus: { fontFamily: fonts.regular, fontSize: 15, color: 'rgba(234, 240, 241, 0.85)', marginTop: 6 },
  caption: { fontFamily: fonts.regular, fontSize: 18, color: colors.dark, marginTop: 16 },
  preConfirmed: { marginTop: 16, gap: 6 },
  preConfirmedTitle: { fontFamily: fonts.bold, fontSize: 13, color: colors.primary },
  preConfirmedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.disabled,
  },
  preConfirmedName: { fontFamily: fonts.bold, fontSize: 14, color: colors.dark, flex: 1 },
  preConfirmedAddress: { fontFamily: fonts.regular, fontSize: 12, color: colors.disabledText, flex: 1, textAlign: 'right' },
  preConfirmedEmpty: { fontFamily: fonts.regular, fontSize: 13, color: colors.disabledText, marginTop: 14 },
  // Generous bottom space mirrors the mockup's proportions (sheet ~half the screen).
  nextRoute: { fontFamily: fonts.regular, fontSize: 44, color: colors.dark, marginTop: 20, marginBottom: 120 },
  empty: { fontFamily: fonts.regular, fontSize: 14, color: colors.disabledText, textAlign: 'center', marginTop: 24 },
  error: { fontFamily: fonts.regular, fontSize: 14, color: colors.danger, marginBottom: 12 },
  fullBleedRoot: { flex: 1, backgroundColor: colors.disabled },
  mapHeaderCard: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    backgroundColor: 'rgba(234, 240, 241, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(34, 57, 58, 0.12)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 6,
    elevation: 4,
  },
  mapRouteTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.dark, flexShrink: 1 },
  mapStatus: { fontFamily: fonts.regular, fontSize: 12, color: colors.disabledText, flexShrink: 1, textAlign: 'right' },
  mapErrorCard: {
    fontFamily: fonts.bold,
    fontSize: 13,
    color: colors.white,
    backgroundColor: 'rgba(181, 43, 43, 0.94)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    overflow: 'hidden',
  },
  mapLocationAlert: {
    backgroundColor: colors.accent,
    borderWidth: 1.5,
    borderColor: 'rgba(34, 57, 58, 0.2)',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 6,
    elevation: 4,
  },
  mapLocationAlertText: {
    fontFamily: fonts.bold,
    fontSize: 13,
    color: colors.dark,
    lineHeight: 18,
  },
  retryBtn: {
    alignSelf: 'flex-start',
    marginTop: 8,
    paddingHorizontal: 12,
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
  mapNoticeCard: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.dark,
    backgroundColor: 'rgba(234, 240, 241, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(34, 57, 58, 0.12)',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    overflow: 'hidden',
  },
  notice: { fontFamily: fonts.regular, fontSize: 14, color: colors.disabledText, marginBottom: 12 },
  savedNotice: { fontFamily: fonts.regular, fontSize: 14, color: colors.primary, textAlign: 'center', marginBottom: 12 },
  finishedIcon: {
    alignSelf: 'center',
    width: 168,
    height: 168,
    borderRadius: 84,
    borderWidth: 6,
    borderColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  finishedText: {
    fontFamily: fonts.regular,
    fontSize: 32,
    color: colors.dark,
    textAlign: 'center',
    marginTop: 36,
    marginBottom: 60,
  },
  finishedFooter: { gap: 10 },
  exportBtn: {
    borderWidth: 1.5,
    borderColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.white,
  },
  exportBtnPressed: { opacity: 0.8 },
  exportBtnLabel: { fontFamily: fonts.bold, fontSize: 15, color: colors.primary },
});
