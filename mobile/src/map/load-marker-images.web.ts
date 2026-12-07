import type { Map as MapLibreMap } from 'maplibre-gl';
import { colors } from '../ui/theme';
import {
  DRIVER_LOGICAL_SIZE,
  MARKER_IMAGE_IDS,
  PASSENGER_DOT_LOGICAL_SIZE,
  PASSENGER_LOGICAL_HEIGHT,
  PASSENGER_LOGICAL_WIDTH,
} from './map-markers';

const PIXEL_RATIO = 3;
const PILL_WIDTH = 80;
const PILL_HEIGHT = 38;

function createCanvasImage(
  logicalWidth: number,
  logicalHeight: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
): ImageData {
  const width = logicalWidth * PIXEL_RATIO;
  const height = logicalHeight * PIXEL_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  draw(ctx, width, height);
  return ctx.getImageData(0, 0, width, height);
}

/** Draws `mobile/assets/driver.svg` (viewBox 0 0 949 949) onto a canvas. */
function drawDriverMarker(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const sx = w / 949;
  const sy = h / 949;
  ctx.save();
  ctx.scale(sx, sy);

  // Dark teal circle
  ctx.beginPath();
  ctx.arc(474.5, 474.5, 474.5, 0, Math.PI * 2);
  ctx.fillStyle = '#22393A';
  ctx.fill();

  // White navigation arrow pointing North (0°)
  ctx.beginPath();
  ctx.moveTo(475, 68);
  ctx.lineTo(736, 801);
  ctx.lineTo(475, 588.145263671875);
  ctx.lineTo(214, 801);
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  ctx.restore();
}

/**
 * Draws `mobile/assets/passenger.svg` (viewBox 0 0 1334 1766, centered to 1334x2583 around
 * circle center (666.5, 1291.5)) onto a canvas so `icon-rotate` pivots around the circle center.
 */
function drawPassengerMarker(ctx: CanvasRenderingContext2D, w: number, h: number, includeCone: boolean): void {
  const viewW = includeCone ? 1334 : 949;
  const viewH = includeCone ? 2583 : 949;
  const sx = w / viewW;
  const sy = h / viewH;
  ctx.save();
  ctx.scale(sx, sy);

  if (includeCone) {
    const grad = ctx.createLinearGradient(667, 0, 667, 1755);
    grad.addColorStop(0.02, 'rgba(44, 134, 100, 0.3137255)');
    grad.addColorStop(1, 'rgba(71, 118, 120, 1)');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(1334, 0);
    ctx.lineTo(640.393798828125, 1755);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  const cx = includeCone ? 666.5 : 474.5;
  const cy = includeCone ? 1291.5 : 474.5;
  const innerCx = includeCone ? 667.5 : 475.5;
  const innerCy = includeCone ? 1292.5 : 475.5;

  // Outer dark teal ring
  ctx.beginPath();
  ctx.arc(cx, cy, 474.5, 0, Math.PI * 2);
  ctx.fillStyle = '#22393A';
  ctx.fill();

  // Inner yellow circle
  ctx.beginPath();
  ctx.arc(innerCx, innerCy, 276.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFC105';
  ctx.fill();

  ctx.restore();
}

/**
 * Draws a 9-slice stretchable rounded pill with a centered downward pointer tail for MapLibre GL JS
 * `icon-text-fit: 'both'`. The two horizontal `stretchX` bands flank the centered tail so the
 * semicircular end-caps, border thickness, and tail never distort at any label length.
 */
function drawPassengerPill(
  ctx: CanvasRenderingContext2D,
  fillColor: string,
  borderColor: string,
): void {
  ctx.save();
  ctx.scale(PIXEL_RATIO, PIXEL_RATIO);

  const left = 2;
  const top = 2;
  const w = PILL_WIDTH - 4; // 76
  const h = 26;
  const r = h / 2; // 13 (full pill caps)
  const cx = PILL_WIDTH / 2; // 40

  // Subtle drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.32)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 2;

  // Rounded pill body
  ctx.beginPath();
  ctx.moveTo(left + r, top);
  ctx.lineTo(left + w - r, top);
  ctx.arc(left + w - r, top + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(left + r, top + h);
  ctx.arc(left + r, top + r, r, Math.PI / 2, -Math.PI / 2);
  ctx.closePath();
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = borderColor;
  ctx.stroke();
  ctx.restore();

  // Centered downward pointer tail matching the pill border
  ctx.beginPath();
  ctx.moveTo(cx - 6.5, top + h - 0.5);
  ctx.lineTo(cx + 6.5, top + h - 0.5);
  ctx.lineTo(cx, top + h + 7);
  ctx.closePath();
  ctx.fillStyle = borderColor;
  ctx.fill();

  ctx.restore();
}

const PILL_STRETCH_OPTIONS = {
  pixelRatio: PIXEL_RATIO,
  // Stretch left & right flat segments on either side of the centered tail (x=32..48)
  stretchX: [
    [16 * PIXEL_RATIO, 32 * PIXEL_RATIO] as [number, number],
    [48 * PIXEL_RATIO, 64 * PIXEL_RATIO] as [number, number],
  ],
  stretchY: [[13 * PIXEL_RATIO, 17 * PIXEL_RATIO] as [number, number]],
  // Text content box inside the pill (logical: left=12, top=6, right=68, bottom=24)
  content: [12 * PIXEL_RATIO, 6 * PIXEL_RATIO, 68 * PIXEL_RATIO, 24 * PIXEL_RATIO] as [
    number,
    number,
    number,
    number,
  ],
};

/** Registers the driver, passenger, and 9-slice pill sprites into a MapLibre GL JS map style. */
export function registerWebMarkerImages(map: MapLibreMap): void {
  if (!map.hasImage(MARKER_IMAGE_IDS.driver)) {
    map.addImage(
      MARKER_IMAGE_IDS.driver,
      createCanvasImage(DRIVER_LOGICAL_SIZE, DRIVER_LOGICAL_SIZE, drawDriverMarker),
      { pixelRatio: PIXEL_RATIO },
    );
  }
  if (!map.hasImage(MARKER_IMAGE_IDS.passenger)) {
    map.addImage(
      MARKER_IMAGE_IDS.passenger,
      createCanvasImage(PASSENGER_LOGICAL_WIDTH, PASSENGER_LOGICAL_HEIGHT, (ctx, w, h) =>
        drawPassengerMarker(ctx, w, h, true),
      ),
      { pixelRatio: PIXEL_RATIO },
    );
  }
  if (!map.hasImage(MARKER_IMAGE_IDS.passengerDot)) {
    map.addImage(
      MARKER_IMAGE_IDS.passengerDot,
      createCanvasImage(PASSENGER_DOT_LOGICAL_SIZE, PASSENGER_DOT_LOGICAL_SIZE, (ctx, w, h) =>
        drawPassengerMarker(ctx, w, h, false),
      ),
      { pixelRatio: PIXEL_RATIO },
    );
  }
  const pills: ReadonlyArray<readonly [string, string, string]> = [
    [MARKER_IMAGE_IDS.pillSelected, colors.accent, colors.dark],
    [MARKER_IMAGE_IDS.pillNearest, colors.primary, colors.white],
    [MARKER_IMAGE_IDS.pillOther, colors.dark, colors.white],
  ];
  for (const [id, fill, border] of pills) {
    if (!map.hasImage(id)) {
      map.addImage(
        id,
        createCanvasImage(PILL_WIDTH, PILL_HEIGHT, (ctx) => drawPassengerPill(ctx, fill, border)),
        PILL_STRETCH_OPTIONS,
      );
    }
  }
}
