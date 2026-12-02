import Constants, { ExecutionEnvironment } from 'expo-constants';
import type { ComponentType } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, fonts } from '../ui/theme';
import { MapFrame } from './map-frame';
import type { LatLng } from './proximity';

export type PassengerMarker = { userId: string; name: string; lat: number; lng: number };

export type PassengersMapProps = {
  driverPosition: LatLng | null;
  passengers: PassengerMarker[];
  height?: number | 'fill';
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
  if (NativeMap) return <NativeMap {...props} />;
  return (
    <MapFrame near={false} height={props.height ?? 420}>
      <View style={styles.box}>
        <Text style={styles.text}>
          {props.passengers.length > 0
            ? `${props.passengers.length} pasajero${props.passengers.length === 1 ? '' : 's'} en el mapa.`
            : 'Esperando la ubicación de los pasajeros…'}
        </Text>
        <Text style={styles.hint}>El mapa necesita un development build (no funciona en Expo Go).</Text>
      </View>
    </MapFrame>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  text: { fontFamily: fonts.bold, fontSize: 16, color: colors.dark, textAlign: 'center' },
  hint: { fontFamily: fonts.regular, fontSize: 13, color: colors.disabledText, marginTop: 6, textAlign: 'center' },
});
