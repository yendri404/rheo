import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { RouteOption } from '../api/types';
import { formatTime12h } from './format-time';
import { colors, fonts, radius } from './theme';

type Props = {
  routes: RouteOption[];
  selected: RouteOption;
  onSelect: (route: RouteOption) => void;
};

/**
 * Dropdown for the driver's home screen: shows the route they are about to run and lets them
 * pick any other one from the company's list. The cyclic order is unaffected — the backend still
 * rotates normally. With a single route there is nothing to choose, so it renders as a plain label.
 *
 * Uses the same modal pattern as CompanySelect so the look is consistent.
 */
export function RouteSelect({ routes, selected, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const canChoose = routes.length > 1;

  const kindLabel = selected.kind === 'pickup' ? 'Recogida' : 'Destino';

  const label = (
    <>
      <Ionicons name="navigate-outline" size={15} color={colors.dark} />
      <Text style={styles.label} numberOfLines={1}>
        {selected.name}
      </Text>
      <Text style={styles.kind}>{kindLabel}</Text>
      {selected.confirmedPassengers.length > 0 && (
        <View style={styles.countBadge}>
          <Text style={styles.countBadgeText}>{selected.confirmedPassengers.length} conf.</Text>
        </View>
      )}
    </>
  );

  if (!canChoose) {
    return (
      <View style={styles.pill} accessibilityLabel={`Ruta: ${selected.name}`}>
        {label}
      </View>
    );
  }

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Ruta seleccionada: ${selected.name}. Cambiar ruta`}
        style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
      >
        {label}
        <Ionicons name="chevron-down" size={15} color={colors.dark} />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Cerrar">
          <Pressable style={styles.card} onPress={() => {}}>
            <Text style={styles.title}>Seleccionar ruta</Text>
            <Text style={styles.message}>
              El orden cíclico se mantiene. Esta selección solo afecta a la próxima carrera.
            </Text>
            <ScrollView style={styles.list}>
              {routes.map((route) => {
                const active = route.id === selected.id;
                return (
                  <Pressable
                    key={route.id}
                    onPress={() => {
                      setOpen(false);
                      onSelect(route);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [styles.option, active && styles.optionActive, pressed && styles.pressed]}
                  >
                    <View style={styles.optionContent}>
                      <Text style={[styles.optionLabel, active && styles.optionLabelActive]} numberOfLines={1}>
                        {route.name}
                      </Text>
                      <Text style={[styles.optionKind, active && styles.optionLabelActive]}>
                        {route.kind === 'pickup' ? 'Recogida' : 'Destino'}
                        {route.opensAt ? ` · ${formatTime12h(route.opensAt)}` : ''}
                      </Text>
                      {route.confirmedPassengers.length > 0 && (
                        <View style={[styles.countBadge, active && styles.countBadgeOnDark]}>
                          <Text style={[styles.countBadgeText, active && styles.countBadgeTextOnDark]}>
                            {route.confirmedPassengers.length} conf.
                          </Text>
                        </View>
                      )}
                    </View>
                    {active && <Ionicons name="checkmark" size={18} color={colors.background} />}
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable
              onPress={() => setOpen(false)}
              accessibilityRole="button"
              style={({ pressed }) => [styles.close, pressed && styles.pressed]}
            >
              <Text style={styles.closeLabel}>Cancelar</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.disabled,
    borderRadius: 999,
    paddingVertical: 7,
    paddingHorizontal: 14,
    alignSelf: 'flex-start',
  },
  label: { fontFamily: fonts.bold, color: colors.dark, fontSize: 15, flexShrink: 1 },
  kind: { fontFamily: fonts.regular, color: colors.disabledText, fontSize: 12 },
  countBadge: {
    backgroundColor: colors.primary,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countBadgeOnDark: { backgroundColor: colors.background },
  countBadgeText: { fontFamily: fonts.bold, fontSize: 11, color: colors.background },
  countBadgeTextOnDark: { color: colors.dark },
  pressed: { opacity: 0.8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(34, 57, 58, 0.55)', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: colors.background, borderRadius: radius.sheet, padding: 24, width: '100%', maxWidth: 420, alignSelf: 'center' },
  title: { fontFamily: fonts.bold, fontSize: 20, color: colors.dark },
  message: { fontFamily: fonts.regular, fontSize: 14, color: colors.disabledText, marginTop: 8, lineHeight: 20 },
  list: { marginTop: 14, maxHeight: 320 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginBottom: 4,
    backgroundColor: colors.disabled,
  },
  optionActive: { backgroundColor: colors.dark },
  optionContent: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  optionLabel: { fontFamily: fonts.bold, fontSize: 15, color: colors.dark, flexShrink: 1 },
  optionLabelActive: { color: colors.background },
  optionKind: { fontFamily: fonts.regular, fontSize: 12, color: colors.disabledText },
  close: {
    marginTop: 16,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: colors.disabled,
    alignItems: 'center',
  },
  closeLabel: { fontFamily: fonts.bold, fontSize: 15, color: colors.dark },
});
