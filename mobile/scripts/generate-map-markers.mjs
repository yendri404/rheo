import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(__dirname, '../assets');

// Logical 1x sizes in pt/px (MapLibre renders @1x/@2x/@3x at these logical dimensions when icon-size = 1).
const DRIVER_LOGICAL_SIZE = 38;
const PASSENGER_DOT_LOGICAL_SIZE = 28;
// passenger.svg viewBox is 1334x1766 with circle (r=474.5, diameter=949) centered at (666.5, 1291.5).
// Extending height to 2 * 1291.5 = 2583 places the circle center at the exact geometric center (50%, 50%)
// while keeping the circle diameter identical to PASSENGER_DOT_LOGICAL_SIZE (28pt).
const PASSENGER_LOGICAL_WIDTH = Math.round((PASSENGER_DOT_LOGICAL_SIZE * 1334) / 949); // 39
const PASSENGER_CENTERED_HEIGHT = Math.round((PASSENGER_DOT_LOGICAL_SIZE * 2583) / 949); // 76
const PILL_LOGICAL_WIDTH = 120;
const PILL_LOGICAL_HEIGHT = 28;
const TAIL_LOGICAL_WIDTH = 14;
const TAIL_LOGICAL_HEIGHT = 8;

const SUPERSAMPLE = 8;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function blendOver(dst, sr, sg, sb, sa) {
  const inv = 1 - sa;
  const outA = sa + dst[3] * inv;
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (sr * sa + dst[0] * dst[3] * inv) / outA,
    (sg * sa + dst[1] * dst[3] * inv) / outA,
    (sb * sa + dst[2] * dst[3] * inv) / outA,
    outA,
  ];
}

function render(width, height, viewW, viewH, sampleFn) {
  const rgba = Buffer.alloc(width * height * 4);
  const samples = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        const vy = ((py + (sy + 0.5) / SUPERSAMPLE) / height) * viewH;
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const vx = ((px + (sx + 0.5) / SUPERSAMPLE) / width) * viewW;
          const [r, g, b, a] = sampleFn(vx, vy);
          // Premultiply for accurate antialiased averaging
          rAcc += r * a;
          gAcc += g * a;
          bAcc += b * a;
          aAcc += a;
        }
      }
      const idx = (py * width + px) * 4;
      const a = aAcc / samples;
      if (a > 0) {
        rgba[idx] = Math.round(Math.min(255, Math.max(0, rAcc / aAcc)));
        rgba[idx + 1] = Math.round(Math.min(255, Math.max(0, gAcc / aAcc)));
        rgba[idx + 2] = Math.round(Math.min(255, Math.max(0, bAcc / aAcc)));
        rgba[idx + 3] = Math.round(Math.min(255, Math.max(0, a * 255)));
      }
    }
  }
  return encodePng(width, height, rgba);
}

/** Matches mobile/assets/driver.svg (viewBox 0 0 949 949). */
function sampleDriver(x, y) {
  let color = [0, 0, 0, 0];
  const dx = x - 474.5;
  const dy = y - 474.5;
  if (dx * dx + dy * dy <= 474.5 * 474.5) {
    color = [34, 57, 58, 1];
  }
  const inRight = pointInTriangle(x, y, 475, 68, 736, 801, 475, 588.145263671875);
  const inLeft = pointInTriangle(x, y, 475, 68, 214, 801, 475, 588.145263671875);
  if (inRight || inLeft) {
    color = blendOver(color, 255, 255, 255, 1);
  }
  return color;
}

/** Matches mobile/assets/passenger.svg (viewBox 0 0 1334 1766, centered to 1334x2583 around circle center 666.5, 1291.5). */
function samplePassenger(x, y, includeCone) {
  let color = [0, 0, 0, 0];
  if (includeCone && pointInTriangle(x, y, 0, 0, 1334, 0, 640.393798828125, 1755)) {
    const rawT = y / 1755;
    const t = Math.min(1, Math.max(0, (rawT - 0.02) / (1 - 0.02)));
    const sr = 44 + (71 - 44) * t;
    const sg = 134 + (118 - 134) * t;
    const sb = 100 + (120 - 100) * t;
    const sa = 0.3137254901960784 + (1 - 0.3137254901960784) * t;
    color = blendOver(color, sr, sg, sb, sa);
  }
  const cx = includeCone ? 666.5 : 474.5;
  const cy = includeCone ? 1291.5 : 474.5;
  const innerCx = includeCone ? 667.5 : 475.5;
  const innerCy = includeCone ? 1292.5 : 475.5;
  const dx = x - cx;
  const dy = y - cy;
  if (dx * dx + dy * dy <= 474.5 * 474.5) {
    color = blendOver(color, 34, 57, 58, 1);
  }
  const idx = x - innerCx;
  const idy = y - innerCy;
  if (idx * idx + idy * idy <= 276.5 * 276.5) {
    color = blendOver(color, 255, 193, 5, 1);
  }
  return color;
}

function signedDistanceRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(px - cx) - (halfW - radius);
  const qy = Math.abs(py - cy) - (halfH - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - radius;
}

function samplePill(x, y, fillRgb, borderRgb) {
  const halfW = PILL_LOGICAL_WIDTH / 2 - 1;
  const halfH = PILL_LOGICAL_HEIGHT / 2 - 1;
  const radius = 10;
  const border = 2.2;
  const d = signedDistanceRoundedBox(x, y, PILL_LOGICAL_WIDTH / 2, PILL_LOGICAL_HEIGHT / 2, halfW, halfH, radius);
  if (d > 0) return [0, 0, 0, 0];
  if (d > -border) return [borderRgb[0], borderRgb[1], borderRgb[2], 1];
  return [fillRgb[0], fillRgb[1], fillRgb[2], 1];
}

function sampleTail(x, y, fillRgb) {
  if (pointInTriangle(x, y, 0.5, 0, TAIL_LOGICAL_WIDTH - 0.5, 0, TAIL_LOGICAL_WIDTH / 2, TAIL_LOGICAL_HEIGHT - 0.5)) {
    return [fillRgb[0], fillRgb[1], fillRgb[2], 1];
  }
  return [0, 0, 0, 0];
}

const DARK = [34, 57, 58];
const WHITE = [255, 255, 255];
const PRIMARY = [45, 134, 101];
const ACCENT = [255, 193, 5];

for (const scale of [1, 2, 3]) {
  const suffix = scale === 1 ? '' : `@${scale}x`;

  const driverPng = render(
    DRIVER_LOGICAL_SIZE * scale,
    DRIVER_LOGICAL_SIZE * scale,
    949,
    949,
    sampleDriver,
  );
  writeFileSync(resolve(ASSETS_DIR, `driver-marker${suffix}.png`), driverPng);

  const passengerPng = render(
    PASSENGER_LOGICAL_WIDTH * scale,
    PASSENGER_CENTERED_HEIGHT * scale,
    1334,
    2583,
    (x, y) => samplePassenger(x, y, true),
  );
  writeFileSync(resolve(ASSETS_DIR, `passenger-marker${suffix}.png`), passengerPng);

  const passengerDotPng = render(
    PASSENGER_DOT_LOGICAL_SIZE * scale,
    PASSENGER_DOT_LOGICAL_SIZE * scale,
    949,
    949,
    (x, y) => samplePassenger(x, y, false),
  );
  writeFileSync(resolve(ASSETS_DIR, `passenger-dot${suffix}.png`), passengerDotPng);

  const pillConfigs = [
    ['passenger-pill-selected', ACCENT, DARK],
    ['passenger-pill-nearest', PRIMARY, WHITE],
    ['passenger-pill-other', DARK, WHITE],
  ];
  for (const [name, fill, border] of pillConfigs) {
    const png = render(
      PILL_LOGICAL_WIDTH * scale,
      PILL_LOGICAL_HEIGHT * scale,
      PILL_LOGICAL_WIDTH,
      PILL_LOGICAL_HEIGHT,
      (x, y) => samplePill(x, y, fill, border),
    );
    writeFileSync(resolve(ASSETS_DIR, `${name}${suffix}.png`), png);
  }

  const tailConfigs = [
    ['passenger-tail-selected', DARK],
    ['passenger-tail-other', WHITE],
  ];
  for (const [name, fill] of tailConfigs) {
    const png = render(
      TAIL_LOGICAL_WIDTH * scale,
      TAIL_LOGICAL_HEIGHT * scale,
      TAIL_LOGICAL_WIDTH,
      TAIL_LOGICAL_HEIGHT,
      (x, y) => sampleTail(x, y, fill),
    );
    writeFileSync(resolve(ASSETS_DIR, `${name}${suffix}.png`), png);
  }
}

console.log('Generated driver, passenger, pill, and tail marker PNGs (@1x, @2x, @3x).');
