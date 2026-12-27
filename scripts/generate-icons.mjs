import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve(import.meta.dirname, '../client/public/icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

// Minimal pure-Node PNG encoder (RGBA, 8-bit)
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function hex(h) {
  const s = h.replace('#', '');
  return [
    parseInt(s.slice(0, 2), 16),
    parseInt(s.slice(2, 4), 16),
    parseInt(s.slice(4, 6), 16),
  ];
}

function clamp(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function blend(buf, size, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const alpha = Math.min(1, a);
  const inv = 1 - alpha;
  buf[idx] = clamp(r * alpha + buf[idx] * inv);
  buf[idx + 1] = clamp(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = clamp(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = 255;
}

function inRoundRect(px, py, cx, cy, hw, hh, rad) {
  const dx = Math.max(Math.abs(px - cx) - (hw - rad), 0);
  const dy = Math.max(Math.abs(py - cy) - (hh - rad), 0);
  return Math.hypot(dx, dy) - rad;
}

function drawRoundedRect(buf, size, x, y, w, h, rad, color) {
  const [r, g, b] = hex(color);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const hw = w / 2;
  const hh = h / 2;
  const x0 = Math.max(0, Math.floor(x - 2));
  const y0 = Math.max(0, Math.floor(y - 2));
  const x1 = Math.min(size - 1, Math.ceil(x + w + 2));
  const y1 = Math.min(size - 1, Math.ceil(y + h + 2));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const d = inRoundRect(px + 0.5, py + 0.5, cx, cy, hw, hh, rad);
      if (d < 1) blend(buf, size, px, py, r, g, b, 1 - Math.max(0, d));
    }
  }
}

function drawCircle(buf, size, cx, cy, radius, color) {
  const [r, g, b] = hex(color);
  const x0 = Math.max(0, Math.floor(cx - radius - 2));
  const y0 = Math.max(0, Math.floor(cy - radius - 2));
  const x1 = Math.min(size - 1, Math.ceil(cx + radius + 2));
  const y1 = Math.min(size - 1, Math.ceil(cy + radius + 2));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - radius;
      if (d < 1) blend(buf, size, px, py, r, g, b, 1 - Math.max(0, d));
    }
  }
}

function renderPresetPng(preset, size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const bgMap = {
    sky: ['#CBEBFF', '#6EBDF0'],
    notes: ['#E8F4FD', '#D2E9FA'],
    calculator: ['#DCEEFB', '#B8DCFA'],
    weather: ['#BFE4FF', '#62B3EE'],
    calendar: ['#E7F4FE', '#CCE7FB'],
    dot: ['#EBF6FF', '#D2EAFC'],
  };
  const [cTop, cBot] = bgMap[preset];
  const [r1, g1, b1] = hex(cTop);
  const [r2, g2, b2] = hex(cBot);
  for (let y = 0; y < size; y++) {
    const t = y / Math.max(1, size - 1);
    const r = Math.round(r1 + (r2 - r1) * t);
    const g = Math.round(g1 + (g2 - g1) * t);
    const b = Math.round(b1 + (b2 - b1) * t);
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }

  // Scale inner artwork down for maskable safe zone
  const s = maskable ? size * 0.72 : size;
  const ox = (size - s) / 2;
  const oy = (size - s) / 2;
  const cx = (v) => ox + v * s;
  const cy = (v) => oy + v * s;
  const sc = (v) => v * s;

  if (preset === 'sky') {
    drawCircle(buf, size, cx(0.35), cy(0.56), sc(0.14), '#FFFFFF');
    drawCircle(buf, size, cx(0.5), cy(0.45), sc(0.18), '#FFFFFF');
    drawCircle(buf, size, cx(0.66), cy(0.56), sc(0.14), '#FFFFFF');
    drawRoundedRect(buf, size, cx(0.24), cy(0.52), sc(0.53), sc(0.18), sc(0.08), '#FFFFFF');
  } else if (preset === 'notes') {
    drawRoundedRect(buf, size, cx(0.24), cy(0.18), sc(0.52), sc(0.64), sc(0.08), '#FFFFFF');
    drawRoundedRect(buf, size, cx(0.32), cy(0.32), sc(0.36), sc(0.055), sc(0.025), '#38A3E8');
    drawRoundedRect(buf, size, cx(0.32), cy(0.46), sc(0.36), sc(0.05), sc(0.025), '#9ECBF0');
    drawRoundedRect(buf, size, cx(0.32), cy(0.58), sc(0.25), sc(0.05), sc(0.025), '#9ECBF0');
    drawRoundedRect(buf, size, cx(0.32), cy(0.70), sc(0.30), sc(0.05), sc(0.025), '#CBE5F9');
  } else if (preset === 'calculator') {
    drawRoundedRect(buf, size, cx(0.23), cy(0.17), sc(0.54), sc(0.66), sc(0.09), '#FFFFFF');
    drawRoundedRect(buf, size, cx(0.30), cy(0.24), sc(0.40), sc(0.14), sc(0.03), '#E5F3FD');
    drawRoundedRect(buf, size, cx(0.30), cy(0.44), sc(0.17), sc(0.14), sc(0.035), '#8AC6F0');
    drawRoundedRect(buf, size, cx(0.53), cy(0.44), sc(0.17), sc(0.14), sc(0.035), '#8AC6F0');
    drawRoundedRect(buf, size, cx(0.30), cy(0.62), sc(0.17), sc(0.14), sc(0.035), '#8AC6F0');
    drawRoundedRect(buf, size, cx(0.53), cy(0.62), sc(0.17), sc(0.14), sc(0.035), '#2F9CE4');
  } else if (preset === 'weather') {
    drawCircle(buf, size, cx(0.60), cy(0.38), sc(0.16), '#FFD873');
    drawCircle(buf, size, cx(0.34), cy(0.58), sc(0.13), '#FFFFFF');
    drawCircle(buf, size, cx(0.47), cy(0.48), sc(0.16), '#FFFFFF');
    drawCircle(buf, size, cx(0.62), cy(0.58), sc(0.13), '#FFFFFF');
    drawRoundedRect(buf, size, cx(0.23), cy(0.54), sc(0.50), sc(0.17), sc(0.08), '#FFFFFF');
  } else if (preset === 'calendar') {
    drawRoundedRect(buf, size, cx(0.21), cy(0.22), sc(0.58), sc(0.58), sc(0.09), '#FFFFFF');
    drawRoundedRect(buf, size, cx(0.21), cy(0.22), sc(0.58), sc(0.18), sc(0.08), '#2F9CE4');
    drawCircle(buf, size, cx(0.36), cy(0.20), sc(0.035), '#1A6DA6');
    drawCircle(buf, size, cx(0.64), cy(0.20), sc(0.035), '#1A6DA6');
    drawRoundedRect(buf, size, cx(0.33), cy(0.49), sc(0.12), sc(0.10), sc(0.025), '#CBEBFF');
    drawRoundedRect(buf, size, cx(0.52), cy(0.49), sc(0.15), sc(0.10), sc(0.025), '#8AC6F0');
    drawRoundedRect(buf, size, cx(0.33), cy(0.64), sc(0.34), sc(0.07), sc(0.03), '#E5F3FD');
  } else if (preset === 'dot') {
    drawCircle(buf, size, cx(0.5), cy(0.5), sc(0.22), '#2F9CE4');
    drawCircle(buf, size, cx(0.5), cy(0.5), sc(0.10), '#FFFFFF');
  }

  return encodePng(size, buf);
}

const SVGS = {
  sky: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#CBEBFF"/><stop offset="1" stop-color="#6EBDF0"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><path d="M22 44h21a9 9 0 0 0 1-18 12 12 0 0 0-23-2 8.5 8.5 0 0 0 1 20Z" fill="#fff"/></svg>`,
  notes: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#DCEEFB"/><rect x="15" y="11" width="34" height="42" rx="5" fill="#fff"/><rect x="21" y="21" width="22" height="4" rx="2" fill="#2F9CE4"/><rect x="21" y="30" width="22" height="3.5" rx="1.7" fill="#9ECBF0"/><rect x="21" y="38" width="15" height="3.5" rx="1.7" fill="#9ECBF0"/><rect x="21" y="46" width="18" height="3" rx="1.5" fill="#CBE5F9"/></svg>`,
  calculator: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#CBE6FA"/><rect x="15" y="11" width="34" height="42" rx="6" fill="#fff"/><rect x="20" y="16" width="24" height="9" rx="2" fill="#E5F3FD"/><rect x="20" y="29" width="10" height="9" rx="2" fill="#8AC6F0"/><rect x="34" y="29" width="10" height="9" rx="2" fill="#8AC6F0"/><rect x="20" y="41" width="10" height="9" rx="2" fill="#8AC6F0"/><rect x="34" y="41" width="10" height="9" rx="2" fill="#2F9CE4"/></svg>`,
  weather: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#BFE4FF"/><stop offset="1" stop-color="#62B3EE"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#g)"/><circle cx="39" cy="24" r="10" fill="#FFD873"/><path d="M21 45h20a8 8 0 0 0 1-16 11 11 0 0 0-21-2 7.5 7.5 0 0 0 0 18Z" fill="#fff"/></svg>`,
  calendar: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#DCEEFB"/><rect x="13" y="14" width="38" height="37" rx="6" fill="#fff"/><rect x="13" y="14" width="38" height="12" rx="5" fill="#2F9CE4"/><rect x="21" y="32" width="9" height="7" rx="2" fill="#CBEBFF"/><rect x="34" y="32" width="10" height="7" rx="2" fill="#8AC6F0"/><rect x="21" y="42" width="23" height="4" rx="2" fill="#E5F3FD"/></svg>`,
  dot: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#E4F3FF"/><circle cx="32" cy="32" r="14" fill="#2F9CE4"/><circle cx="32" cy="32" r="6" fill="#fff"/></svg>`,
};

for (const preset of Object.keys(SVGS)) {
  fs.writeFileSync(path.join(OUT_DIR, `${preset}.svg`), SVGS[preset]);
  fs.writeFileSync(path.join(OUT_DIR, `${preset}-192.png`), renderPresetPng(preset, 192, false));
  fs.writeFileSync(path.join(OUT_DIR, `${preset}-512.png`), renderPresetPng(preset, 512, false));
  fs.writeFileSync(path.join(OUT_DIR, `${preset}-maskable-512.png`), renderPresetPng(preset, 512, true));
}

console.log(`Generated ${Object.keys(SVGS).length} icon presets in ${OUT_DIR}`);
