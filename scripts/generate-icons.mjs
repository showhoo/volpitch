#!/usr/bin/env node
/**
 * Pure-Node zero-dependency PNG icon generator for VolPitch (音扬).
 * Generates real RGBA PNG files at exact 16x16, 32x32, 48x48, and 128x128 dimensions
 * using 4x4 supersampled signed-distance-field rendering + Node built-in zlib.deflateSync.
 *
 * Visual motif: Deep slate squircle + glowing indigo-to-cyan equalizer bars + amber upward pitch chevron.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = path.join(root, "extension", "icons");

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedRect(nx, ny, cx, cy, hw, hh, r) {
  const qx = Math.abs(nx - cx) - hw + r;
  const qy = Math.abs(ny - cy) - hh + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sampleIconPixel(nx, ny) {
  // 1. Slate squircle background
  const bgDist = sdRoundedRect(nx, ny, 0.5, 0.5, 0.455, 0.455, 0.215);
  if (bgDist > 0.004) {
    return [0, 0, 0, 0];
  }

  // Deep slate-indigo gradient (#0B1120 -> #1E1B4B -> #1E293B)
  const diag = clamp01(nx * 0.45 + ny * 0.55);
  let r = mix(15, 29, diag);
  let g = mix(23, 39, diag);
  let b = mix(46, 74, diag);

  // Subtle ambient indigo/cyan radial glow behind the soundwave bars
  const glowDist = Math.hypot((nx - 0.52) * 1.1, (ny - 0.58) * 1.1);
  const glow = Math.max(0, 1 - glowDist * 2.1);
  r += glow * 26;
  g += glow * 34;
  b += glow * 72;

  // Crisp luminous rim
  if (bgDist > -0.028) {
    const rimT = clamp01(nx);
    r = mix(r, mix(99, 56, rimT), 0.38);
    g = mix(g, mix(102, 189, rimT), 0.38);
    b = mix(b, mix(241, 248, rimT), 0.38);
  }

  // 2. Four crisp ascending equalizer / soundwave bars (bottom-aligned at y=0.79)
  // Centered x positions: 0.26, 0.415, 0.57, 0.725
  const baseBottom = 0.795;
  const barSpecs = [
    { cx: 0.255, top: 0.55, w: 0.056 },
    { cx: 0.415, top: 0.43, w: 0.056 },
    { cx: 0.575, top: 0.33, w: 0.056 },
    { cx: 0.735, top: 0.47, w: 0.056 },
  ];

  let minBarDist = 1e9;
  let activeBarIdx = -1;
  for (let i = 0; i < barSpecs.length; i++) {
    const bar = barSpecs[i];
    const cy = (bar.top + baseBottom) * 0.5;
    const hh = (baseBottom - bar.top) * 0.5;
    const d = sdRoundedRect(nx, ny, bar.cx, cy, bar.w, hh, 0.044);
    if (d < minBarDist) {
      minBarDist = d;
      activeBarIdx = i;
    }
  }

  // Soft outer halo around bars
  if (minBarDist > 0 && minBarDist < 0.055) {
    const halo = (1 - minBarDist / 0.055) * 0.32;
    r = mix(r, 99, halo);
    g = mix(g, 179, halo);
    b = mix(b, 248, halo);
  }

  if (minBarDist <= 0) {
    // Indigo (#6366F1) at bottom-left to Sky Cyan (#38BDF8) at top-right
    const barT = clamp01((activeBarIdx / 3) * 0.55 + (1 - ny) * 0.6);
    r = mix(99, 56, barT);
    g = mix(102, 206, barT);
    b = mix(241, 250, barT);
  }

  // 3. Upward pitch-boost chevron (^) in luminous amber (#F59E0B -> #FCD34D) above upper bars
  const chevLeft = sdSegment(nx, ny, 0.445, 0.255, 0.575, 0.165);
  const chevRight = sdSegment(nx, ny, 0.575, 0.165, 0.705, 0.255);
  const chevDist = Math.min(chevLeft, chevRight) - 0.041;

  if (chevDist > 0 && chevDist < 0.045) {
    const halo = (1 - chevDist / 0.045) * 0.38;
    r = mix(r, 245, halo);
    g = mix(g, 158, halo);
    b = mix(b, 11, halo);
  }

  if (chevDist <= 0) {
    const ct = clamp01((0.26 - ny) * 9);
    r = mix(245, 253, ct);
    g = mix(158, 224, ct);
    b = mix(11, 71, ct);
  }

  return [
    Math.min(255, Math.max(0, Math.round(r))),
    Math.min(255, Math.max(0, Math.round(g))),
    Math.min(255, Math.max(0, Math.round(b))),
    255,
  ];
}

function renderIconSize(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = 4;
  const totalSamples = samples * samples;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      for (let sy = 0; sy < samples; sy++) {
        const ny = (y + (sy + 0.5) / samples) / size;
        for (let sx = 0; sx < samples; sx++) {
          const nx = (x + (sx + 0.5) / samples) / size;
          const [pr, pg, pb, pa] = sampleIconPixel(nx, ny);
          const alphaWeight = pa / 255;
          sumR += pr * alphaWeight;
          sumG += pg * alphaWeight;
          sumB += pb * alphaWeight;
          sumA += pa;
        }
      }

      const idx = (y * size + x) * 4;
      const avgA = Math.round(sumA / totalSamples);
      if (avgA === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const alphaSum = sumA / 255;
        rgba[idx] = Math.min(255, Math.round(sumR / alphaSum));
        rgba[idx + 1] = Math.min(255, Math.round(sumG / alphaSum));
        rgba[idx + 2] = Math.min(255, Math.round(sumB / alphaSum));
        rgba[idx + 3] = avgA;
      }
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

fs.mkdirSync(iconsDir, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const outPath = path.join(iconsDir, `icon-${size}.png`);
  const png = renderIconSize(size);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${size}x${size}px, ${png.length} bytes)`);
}
