import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  DRIVER_LOGICAL_SIZE,
  MARKER_IMAGE_IDS,
  PASSENGER_LOGICAL_HEIGHT,
  PASSENGER_LOGICAL_WIDTH,
} from './map-markers';

const PIXEL_RATIO = 3;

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
 * Draws `mobile/assets/passenger.svg` (viewBox 0 0 949 1267, centered to 949x1585 around
 * circle center (474.5, 792.5)) onto a canvas so `icon-rotate` pivots around the circle center.
 */
function drawPassengerMarker(ctx: CanvasRenderingContext2D, w: number, h: number, includeCone: boolean): void {
  const viewH = includeCone ? 1585 : 949;
  const sx = w / 949;
  const sy = h / viewH;
  ctx.save();
  ctx.scale(sx, sy);

  if (includeCone) {
    const grad = ctx.createLinearGradient(474.5, 0, 474.5, 1256);
    grad.addColorStop(0.02, 'rgba(255, 193, 5, 0.0588235)');
    grad.addColorStop(1, 'rgba(71, 118, 120, 1)');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(949, 0);
    ctx.lineTo(455.572509765625, 1256);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  const cy = includeCone ? 792.5 : 474.5;
  const innerCy = includeCone ? 793 : 475;

  // Outer dark teal ring
  ctx.beginPath();
  ctx.arc(474.5, cy, 474.5, 0, Math.PI * 2);
  ctx.fillStyle = '#22393A';
  ctx.fill();

  // Inner yellow circle
  ctx.beginPath();
  ctx.arc(475, innerCy, 417, 0, Math.PI * 2);
  ctx.fillStyle = '#FFC105';
  ctx.fill();

  ctx.restore();
}

/** Registers the driver and passenger marker sprites into a MapLibre GL JS map style. */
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
      createCanvasImage(PASSENGER_LOGICAL_WIDTH, PASSENGER_LOGICAL_WIDTH, (ctx, w, h) =>
        drawPassengerMarker(ctx, w, h, false),
      ),
      { pixelRatio: PIXEL_RATIO },
    );
  }
}
