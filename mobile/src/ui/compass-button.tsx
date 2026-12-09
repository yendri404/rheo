import { Pressable, StyleSheet } from 'react-native';
import Svg, { Circle, G, Polygon, Text as SvgText } from 'react-native-svg';
import { normalizeHeading } from '../location/heading';
import { colors } from './theme';

export type CompassButtonProps = {
  /** Driver's current facing direction (degrees clockwise from North), or null if unknown. */
  facingHeading: number | null;
  /** Current map camera bearing (degrees clockwise from North). */
  mapBearing: number;
  /** Whether the map is currently locked to rotate with the route/driving direction. */
  alignedToRoute: boolean;
  onPress: () => void;
};

/**
 * Compact circular compass pinned to the right side of the map controls.
 * - Inactive (white): North-up map; needle shows which direction you are facing.
 * - Active (solid primary green + white border + accent needle): Map rotation is locked to
 *   follow the route/driving direction; needle shows true North relative to the rotated map.
 */
export function CompassButton({ facingHeading, mapBearing, alignedToRoute, onPress }: CompassButtonProps) {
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
      <Svg width={46} height={46} viewBox="0 0 36 36">
        <Circle
          cx={18}
          cy={18}
          r={15.5}
          fill={alignedToRoute ? colors.primary : colors.white}
          stroke={alignedToRoute ? 'rgba(255, 255, 255, 0.45)' : 'rgba(34, 57, 58, 0.18)'}
          strokeWidth={1.5}
        />
        <SvgText
          x={18}
          y={8.6}
          fontSize={7.5}
          fontWeight="bold"
          fill={alignedToRoute ? colors.white : colors.dark}
          textAnchor="middle"
        >
          N
        </SvgText>
        <G transform={`rotate(${needleAngle.toFixed(1)}, 18, 18)`}>
          {/* Forward / North tip */}
          <Polygon points="18,8.5 22.5,18 18,16 13.5,18" fill={alignedToRoute ? colors.accent : colors.primary} />
          {/* Rear / South tail */}
          <Polygon
            points="18,27.5 22.5,18 18,20 13.5,18"
            fill={alignedToRoute ? colors.white : colors.dark}
            opacity={alignedToRoute ? 0.85 : 0.45}
          />
          <Circle cx={18} cy={18} r={2.4} fill={alignedToRoute ? colors.white : colors.dark} />
        </G>
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.white,
    borderWidth: 2.5,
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
    backgroundColor: colors.primary,
    borderColor: colors.white,
    borderWidth: 3,
  },
  pressed: { opacity: 0.85 },
});
