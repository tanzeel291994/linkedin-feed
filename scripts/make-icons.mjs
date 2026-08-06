#!/usr/bin/env node
/**
 * Generates the extension icons as PNGs with zero dependencies.
 * Checked-in binaries are annoying to review; a 90-line rasterizer is not.
 *
 * The mark: three stacked bars of decreasing length on a dark rounded square —
 * a feed, sorted.
 */
import { deflateSync } from 'node:zlib';
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';

const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'icons');

const BG = [17, 24, 39]; // slate-900
const BARS = [
  [56, 189, 248], // sky-400
  [129, 140, 248], // indigo-400
  [148, 163, 184], // slate-400
];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  // 10..12: deflate, adaptive filtering, no interlace — all zero already.

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter type: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Signed distance to a rounded rect, used for cheap analytic antialiasing. */
function roundedRectDistance(x, y, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(x - cx) - (halfW - r);
  const dy = Math.abs(y - cy) - (halfH - r);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - r;
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const s = size / 128; // geometry is authored at 128px and scaled down

  const bars = BARS.map((color, i) => ({
    color,
    cy: (40 + i * 24) * s,
    halfW: ((44 - i * 9) * s) / 2,
    halfH: (10 * s) / 2,
    cx: 24 * s + ((44 - i * 9) * s) / 2,
    r: Math.min(5 * s, (10 * s) / 2),
  }));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px0 = x + 0.5;
      const py0 = y + 0.5;
      const o = (y * size + x) * 4;

      // Background plate.
      const plate = roundedRectDistance(px0, py0, size / 2, size / 2, size / 2, size / 2, 26 * s);
      const plateA = Math.max(0, Math.min(1, 0.5 - plate));
      let [r, g, b] = BG;
      let a = plateA;

      for (const bar of bars) {
        const d = roundedRectDistance(px0, py0, bar.cx, bar.cy, bar.halfW, bar.halfH, bar.r);
        const cov = Math.max(0, Math.min(1, 0.5 - d)) * plateA;
        if (cov > 0) {
          r = Math.round(r * (1 - cov) + bar.color[0] * cov);
          g = Math.round(g * (1 - cov) + bar.color[1] * cov);
          b = Math.round(b * (1 - cov) + bar.color[2] * cov);
          a = Math.max(a, cov);
        }
      }

      px[o] = r;
      px[o + 1] = g;
      px[o + 2] = b;
      px[o + 3] = Math.round(a * 255);
    }
  }
  return px;
}

await mkdir(outDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  await writeFile(join(outDir, `icon${size}.png`), encodePng(size, render(size)));
}
console.log(`✓ icons written -> ${outDir}`);
