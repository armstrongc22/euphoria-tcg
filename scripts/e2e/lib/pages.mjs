// Synthetic manga pages for the staging test chapters: 800×1200 PNGs, a distinct colour per chapter, N bars = page N.
// Nothing here is real artwork.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) { const [r, g, b] = pixel(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** Writes <out>/ch1 (4 pages, free chapter) and <out>/ch2 (5 pages, premium chapter). */
export function writeTestPages(out) {
  const W = 800, H = 1200;
  const sets = { ch1: { pages: 4, base: [40, 70, 120] }, ch2: { pages: 5, base: [110, 40, 90] } };
  for (const [name, { pages, base }] of Object.entries(sets)) {
    const dir = path.join(out, name);
    mkdirSync(dir, { recursive: true });
    for (let n = 1; n <= pages; n++) {
      const buf = png(W, H, (x, y) => {
        const border = x < 24 || y < 24 || x >= W - 24 || y >= H - 24;
        if (border) return [235, 235, 235];
        const bar = Math.floor((x - 80) / 110);
        if (y > 300 && y < 900 && x >= 80 && bar < n && (x - 80) % 110 < 70) return [250, 250, 250];
        const t = y / H;
        return [Math.round(base[0] * (1 - t) + 10 * t), Math.round(base[1] * (1 - t) + 10 * t), Math.round(base[2] * (1 - t) + 10 * t)];
      });
      writeFileSync(path.join(dir, `${String(n).padStart(3, "0")}.png`), buf);
    }
  }
}
