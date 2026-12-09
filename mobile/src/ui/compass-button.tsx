import { Pressable, StyleSheet } from 'react-native';
import Svg, { Circle, G, Polygon, Text as SvgText } from 'react-native-svg';
import { normalizeHeading } from '../location/heading';
import { colors } from './theme';

export type CompassButtonProps = {
  /** Driver's current facing direction (degrees clockwise from North), or null if unknown. */
  facingHeading: number | null;
  /** Current map camera bearing (degrees clockwise from North). */
  mapBearing: number;
  /** Whether the map is currently rotated to match the route/driving direction. */
  alignedToRoute: boolean;
  onPress: () => void;
};

/**
 * Compact circular compass placed beside the "Más cercano" button.
 * - Shows which direction the driver is facing (needle rotates with heading in North-up mode;
 *   in route-aligned mode, the North needle rotates by `-mapBearing` like standard navigation apps).
 * - Tapping toggles rotating the map to match the direction of the active route vs. North-up.
 */
export function CompassButton({ facingHeading, mapBearing, alignedToRoute, onPress }: CompassButtonProps) {
  // In route-aligned mode, show where North is relative to the rotated map (`-mapBearing`).
  // In North-up mode, point the needle toward where the driver is facing (`facingHeading`).
  const needleAngle = alignedToRoute
    ? normalizeHeading(-mapBearing)
    : facingHeading !== null && Number.isFinite(facingHeading)
      ? normalizeHeading(facingHeading)
      : 0;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={alignedToRoute ? 'Orientar mapa al norte' : 'Alinear mapa a la dirección de la ruta'}
      accessibilityState={{ selected: alignedToRoute }}
      style={({ pressed }) => [
        styles.button,
        alignedToRoute && styles.buttonActive,
        pressed && styles.pressed,
      ]}
    >
      <Svg width={34} height={34} viewBox="0 0 36 36">
        <Circle
          cx={18}
          cy={18}
          r={15.5}
          fill={alignedToRoute ? colors.background : colors.white}
          stroke={alignedToRoute ? colors.primary : 'rgba(34, 57, 58, 0.18)'}
          strokeWidth={1.5}
        />
        <SvgText
          x={18}
          y={8.2}
          fontSize={6.5}
          fontWeight="bold"
          fill={alignedToRoute ? colors.primary : colors.dark}
          textAnchor="middle"
        >
          N
        </SvgText>
        <G transform={`rotate(${needleAngle.toFixed(1)}, 18, 18)`}>
          {/* Forward / North tip */}
          <Polygon points="18,9.5 21.5,18 18,16.5 14.5,18" fill={alignedToRoute ? colors.danger : colors.primary} />
          {/* Rear / South tail */}
          <Polygon points="18,26.5 21.5,18 18,19.5 14.5,18" fill={colors.dark} opacity={0.45} />
          <Circle cx={18} cy={18} r={2} fill={colors.dark} />
        </G>
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.white,
    borderWidth: 2,
    borderColor: colors.dark,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 5,
    elevation: 6,
  },
  buttonActive: {
    borderColor: colors.primary,
    backgroundColor: colors.background,
  },
  pressed: { opacity: 0.85 },
});
