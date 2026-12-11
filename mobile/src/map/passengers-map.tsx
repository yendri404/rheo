import Constants, { ExecutionEnvironment } from 'expo-constants';
import type { ComponentType, ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts } from '../ui/theme';
import { MapFrame } from './map-frame';
import type { LatLng } from './proximity';
import type { RouteFetcher } from './use-driving-route';

export type PassengerMarker = {
  userId: string;
  name: string;
  lat: number;
  lng: number;
  heading?: number | null;
};

export type PassengersMapProps = {
  driverPosition: (LatLng & { heading?: number | null; accuracy?: number | null; speed?: number | null }) | null;
  /** Live compass/gyro or GPS heading of the driver in degrees clockwise from North. */
  driverHeading?: number | null;
  passengers: PassengerMarker[];
  height?: number | 'fill';
  /** Removes border/radius so the map fills the entire screen behind floating controls. */
  fullBleed?: boolean;
  /** Floating UI overlaid at the top inside the GPS map (top bar, route header, notices). */
  topOverlay?: ReactNode;
  /** Floating primary action (e.g. "Terminar ruta") stacked below the map buttons inside the GPS map. */
  bottomAction?: ReactNode;
  /** Optional backend route fetcher (OSRM + Valhalla fallback, cached server-side). */
  fetchRoute?: RouteFetcher;
  /**
   * Called when the driver's road-snapped position (active driving route or nearest street fallback,
   * `null` when unsnapped) or active route heading (`null` when off-route) changes.
   */
  onRoutePoseChange?: (pose: { position: LatLng | null; heading: number | null }) => void;
  /** Called when the active target passenger (tapped or nearest) changes, so the backend can notify them. */
  onTargetPassengerChange?: (userId: string | null) => void;
};

function loadNativeMap(): ComponentType<PassengersMapProps> | null {
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null; // Expo Go
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('./native-passengers-map') as typeof import('./native-passengers-map')).NativePassengersMap;
  } catch {
    return null;
  }
}

const NativeMap = loadNativeMap();

export function PassengersMap(props: PassengersMapProps) {
  const insets = useSafeAreaInsets();
  if (NativeMap) return <NativeMap {...props} />;
  return (
    <MapFrame near={false} height={props.height ?? 420} fullBleed={props.fullBleed}>
      <View style={styles.box}>
        <Text style={styles.text}>
          {props.passengers.length > 0
            ? `${props.passengers.length} pasajero${props.passengers.length === 1 ? '' : 's'} en el mapa.`
            : 'Esperando la ubicación de los pasajeros…'}
        </Text>
        <Text style={styles.hint}>El mapa necesita un development build (no funciona en Expo Go).</Text>
      </View>
      {props.topOverlay && (
        <View style={[styles.topOverlay, { paddingTop: (props.fullBleed ? insets.top : 0) + 8 }]} pointerEvents="box-none">
          {props.topOverlay}
        </View>
      )}
      {props.bottomAction && (
        <View
          style={[styles.bottomOverlay, { bottom: (props.fullBleed ? insets.bottom : 0) + 12 }]}
          pointerEvents="box-none"
        >
          {props.bottomAction}
        </View>
      )}
    </MapFrame>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  text: { fontFamily: fonts.bold, fontSize: 16, color: colors.dark, textAlign: 'center' },
  hint: { fontFamily: fonts.regular, fontSize: 13, color: colors.disabledText, marginTop: 6, textAlign: 'center' },
  topOverlay: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    gap: 8,
    zIndex: 10,
  },
  bottomOverlay: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 10,
  },
});
