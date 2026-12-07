import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(__dirname, '../assets');

// Logical 1x sizes in pt/px (MapLibre renders @1x/@2x/@3x at these logical dimensions when icon-size = 1).
const DRIVER_LOGICAL_SIZE = 38;
const PASSENGER_LOGICAL_WIDTH = 28;
// passenger.svg viewBox is 949x1267 with circle center at (474.5, 792.5).
// Extending height to 2 * 792.5 = 1585 places the circle center at the exact geometric center (50%, 50%).
const PASSENGER_CENTERED_HEIGHT = Math.round((PASSENGER_LOGICAL_WIDTH * 1585) / 949); // 47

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

/** Matches mobile/assets/passenger.svg (viewBox 0 0 949 1267, centered to 949x1585 around circle center 474.5, 792.5). */
function samplePassenger(x, y, includeCone) {
  let color = [0, 0, 0, 0];
  if (includeCone && pointInTriangle(x, y, 0, 0, 949, 0, 455.572509765625, 1256)) {
    const rawT = y / 1256;
    const t = Math.min(1, Math.max(0, (rawT - 0.02) / (1 - 0.02)));
    const sr = 255 + (71 - 255) * t;
    const sg = 193 + (118 - 193) * t;
    const sb = 5 + (120 - 5) * t;
    const sa = 0.058823529411764705 + (1 - 0.058823529411764705) * t;
    color = blendOver(color, sr, sg, sb, sa);
  }
  const cy = includeCone ? 792.5 : 474.5;
  const innerCy = includeCone ? 793 : 475;
  const dx = x - 474.5;
  const dy = y - cy;
  if (dx * dx + dy * dy <= 474.5 * 474.5) {
    color = blendOver(color, 34, 57, 58, 1);
  }
  const idx = x - 475;
  const idy = y - innerCy;
  if (idx * idx + idy * idy <= 417 * 417) {
    color = blendOver(color, 255, 193, 5, 1);
  }
  return color;
}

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
    949,
    1585,
    (x, y) => samplePassenger(x, y, true),
  );
  writeFileSync(resolve(ASSETS_DIR, `passenger-marker${suffix}.png`), passengerPng);

  const passengerDotPng = render(
    PASSENGER_LOGICAL_WIDTH * scale,
    PASSENGER_LOGICAL_WIDTH * scale,
    949,
    949,
    (x, y) => samplePassenger(x, y, false),
  );
  writeFileSync(resolve(ASSETS_DIR, `passenger-dot${suffix}.png`), passengerDotPng);
}

console.log('Generated driver-marker, passenger-marker, and passenger-dot PNGs (@1x, @2x, @3x).');
