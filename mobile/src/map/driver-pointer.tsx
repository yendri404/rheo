import Svg, { Circle, G, Path, Rect } from 'react-native-svg';
import { colors } from '../ui/theme';

/** Artwork viewBox from `mobile/assets/pointer.svg` (Rheo van above a downward pointer triangle). */
export const DRIVER_POINTER_VIEWBOX = { width: 364, height: 646 } as const;

/** Exact triangle tip in `pointer.svg` (`M6,273L350,273L171,646Z`). */
export const DRIVER_POINTER_TIP = { x: 171, y: 646 } as const;

export function driverPointerHeightForWidth(width: number): number {
  return (width * DRIVER_POINTER_VIEWBOX.height) / DRIVER_POINTER_VIEWBOX.width;
}

/**
 * Pixel offset `[dx, dy]` to pair with MapLibre `anchor="bottom"` so the exact triangle tip
 * `(171, 646)` — not the bottom-center `(182, 646)` — sits directly on the GPS coordinate.
 *
 * Works identically on both web (`maplibre-gl` `MarkerOptions.offset`) and native
 * (`@maplibre/maplibre-react-native` `<Marker offset={...} />`, both Android and iOS):
 * positive `x` shifts the marker right, bringing the slightly left-of-center tip onto `(0, 0)`.
 */
export function driverPointerOffset(width: number): [number, number] {
  const dx = ((DRIVER_POINTER_VIEWBOX.width / 2 - DRIVER_POINTER_TIP.x) / DRIVER_POINTER_VIEWBOX.width) * width;
  return [dx, 0];
}

type DriverPointerProps = {
  /** Rendered width in px; height follows the 364:646 artwork ratio. */
  width?: number;
  /** Van body, wheels, bulb details and outer triangle border. */
  color?: string;
  /** Van cut-outs and inner triangle fill. */
  cutout?: string;
};

/**
 * Same artwork as {@link DriverPointer}, as a self-contained HTML SVG string (no DOM IDs) for
 * MapLibre GL JS web markers. Keep path data in sync with the React tree below and
 * `mobile/assets/pointer.svg`.
 */
export function driverPointerSvgHtml(
  width: number,
  color: string = colors.primary,
  cutout: string = colors.white,
): string {
  const height = driverPointerHeightForWidth(width);
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${DRIVER_POINTER_VIEWBOX.width} ${DRIVER_POINTER_VIEWBOX.height}" xmlns="http://www.w3.org/2000/svg" fill="none" aria-hidden="true" style="display:block">
  <path fill="${color}" d="M26 6H202C238 6 258 22 268 42L288 102C336 114 350 134 350 162V201C350 214.333 343.333 221 330 221H306C306 197.804 287.196 179 264 179C240.804 179 222 197.804 222 221H134C134 197.804 115.196 179 92 179C68.804 179 50 197.804 50 221H26C12.667 221 6 214.333 6 201V26C6 12.667 12.667 6 26 6Z"/>
  <circle cx="92" cy="221" r="34" fill="${color}"/>
  <circle cx="264" cy="221" r="34" fill="${color}"/>
  <rect x="212" y="116" width="60" height="52" rx="10" stroke="${cutout}" stroke-width="4" stroke-linejoin="round"/>
  <path d="M226 134H242" stroke="${cutout}" stroke-width="4" stroke-linecap="round"/>
  <circle cx="92" cy="221" r="8" fill="${cutout}"/>
  <circle cx="264" cy="221" r="8" fill="${cutout}"/>
  <path d="M213 31C233 31 244 37 250 47L265 101H213Z" fill="${cutout}" stroke="${cutout}" stroke-width="6" stroke-linejoin="round"/>
  <path fill="${cutout}" d="M84.98 129.245C61.813 133.153 38.778 121.634 28.007 100.754C17.236 79.875 21.201 54.427 37.814 37.814C54.427 21.201 79.875 17.236 100.754 28.007C121.634 38.778 133.153 61.813 129.245 84.98C132.569 95.799 136.811 102.87 145.296 111.355L111.355 145.296C102.87 136.811 95.799 132.569 84.98 129.245Z"/>
  <rect x="107.983" y="128.983" width="52" height="10" rx="5" fill="${cutout}" transform="matrix(0.707107 -0.707107 0.707107 0.707107 -55.497475 133.982756)"/>
  <rect x="120.175" y="138.175" width="46" height="10" rx="5" fill="${cutout}" transform="matrix(0.707107 -0.707107 0.707107 0.707107 -59.305087 143.175144)"/>
  <path fill="${cutout}" d="M138.225 159.439L159.438 138.225C164.153 142.939 162.974 148.832 155.903 155.903C148.832 162.974 142.939 164.153 138.225 159.439Z"/>
  <g stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <path d="M119.134 134.69L78.121 93.678M134.69 119.134L93.678 78.121"/>
    <path d="M78.121 93.678L72.111 79.889L85.899 85.899L79.889 72.111L93.678 78.121"/>
    <path d="M37.816 71.757C38.681 65.203 41.24 58.988 45.241 53.726" opacity="0.9"/>
  </g>
  <path fill="${color}" d="M6 273H350L171 646Z"/>
  <path fill="${cutout}" d="M22 281H330L172 591Z"/>
</svg>`;
}

/**
 * Driver GPS pointer pin: Rheo van above a downward-pointing triangle whose tip `(171, 646)` marks
 * the exact GPS coordinate. Source artwork: `mobile/assets/pointer.svg`.
 */
export function DriverPointer({ width = 46, color = colors.primary, cutout = colors.white }: DriverPointerProps) {
  return (
    <Svg
      width={width}
      height={driverPointerHeightForWidth(width)}
      viewBox={`0 0 ${DRIVER_POINTER_VIEWBOX.width} ${DRIVER_POINTER_VIEWBOX.height}`}
      fill="none"
    >
      {/* Van body and wheels */}
      <Path
        fill={color}
        d="M26 6H202C238 6 258 22 268 42L288 102C336 114 350 134 350 162V201C350 214.333 343.333 221 330 221H306C306 197.804 287.196 179 264 179C240.804 179 222 197.804 222 221H134C134 197.804 115.196 179 92 179C68.804 179 50 197.804 50 221H26C12.667 221 6 214.333 6 201V26C6 12.667 12.667 6 26 6Z"
      />
      <Circle cx={92} cy={221} r={34} fill={color} />
      <Circle cx={264} cy={221} r={34} fill={color} />

      {/* Door */}
      <Rect x={212} y={116} width={60} height={52} rx={10} stroke={cutout} strokeWidth={4} strokeLinejoin="round" />
      <Path d="M226 134H242" stroke={cutout} strokeWidth={4} strokeLinecap="round" />

      {/* Wheel hubs */}
      <Circle cx={92} cy={221} r={8} fill={cutout} />
      <Circle cx={264} cy={221} r={8} fill={cutout} />

      {/* Windshield */}
      <Path
        d="M213 31C233 31 244 37 250 47L265 101H213Z"
        fill={cutout}
        stroke={cutout}
        strokeWidth={6}
        strokeLinejoin="round"
      />

      {/* Bulb */}
      <Path
        fill={cutout}
        d="M84.98 129.245C61.813 133.153 38.778 121.634 28.007 100.754C17.236 79.875 21.201 54.427 37.814 37.814C54.427 21.201 79.875 17.236 100.754 28.007C121.634 38.778 133.153 61.813 129.245 84.98C132.569 95.799 136.811 102.87 145.296 111.355L111.355 145.296C102.87 136.811 95.799 132.569 84.98 129.245Z"
      />
      <Rect
        x={107.983}
        y={128.983}
        width={52}
        height={10}
        rx={5}
        fill={cutout}
        transform="matrix(0.707107 -0.707107 0.707107 0.707107 -55.497475 133.982756)"
      />
      <Rect
        x={120.175}
        y={138.175}
        width={46}
        height={10}
        rx={5}
        fill={cutout}
        transform="matrix(0.707107 -0.707107 0.707107 0.707107 -59.305087 143.175144)"
      />
      <Path
        fill={cutout}
        d="M138.225 159.439L159.438 138.225C164.153 142.939 162.974 148.832 155.903 155.903C148.832 162.974 142.939 164.153 138.225 159.439Z"
      />

      {/* Bulb details */}
      <G stroke={color} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round">
        <Path d="M119.134 134.69L78.121 93.678M134.69 119.134L93.678 78.121" />
        <Path d="M78.121 93.678L72.111 79.889L85.899 85.899L79.889 72.111L93.678 78.121" />
        <Path d="M37.816 71.757C38.681 65.203 41.24 58.988 45.241 53.726" opacity={0.9} />
      </G>

      {/* Pointer triangle (tip at 171, 646) */}
      <Path fill={color} d="M6 273H350L171 646Z" />
      <Path fill={cutout} d="M22 281H330L172 591Z" />
    </Svg>
  );
}
