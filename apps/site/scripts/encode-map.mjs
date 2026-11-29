/**
 * Encode the world map for the browser from its lossless source.
 *
 *   public/maps/euphoria-base-map.png   the lossless source (kept, never edited)
 *   public/maps/euphoria-base-map.webp  what the site loads: same 1122×1402 size,
 *                                       WebP quality 90 (~450 kB instead of 2.8 MB)
 *
 * The size must stay the same: the 2D map places markers from the image's
 * natural size. Run by hand after replacing the source:
 *
 *   node apps/site/scripts/encode-map.mjs
 *
 * Uses sharp, which the repo already has through wrangler (miniflare).
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const sharp = createRequire(path.join(repoRoot, "package.json"))("sharp");

const src = path.join(repoRoot, "public/maps/euphoria-base-map.png");
const out = path.join(repoRoot, "public/maps/euphoria-base-map.webp");

const meta = await sharp(src).metadata();
const info = await sharp(src).webp({ quality: 90, effort: 6, smartSubsample: true }).toFile(out);
if (info.width !== meta.width || info.height !== meta.height) {
  throw new Error(`size changed: ${meta.width}x${meta.height} → ${info.width}x${info.height}`);
}
console.log(`${path.relative(repoRoot, out)}: ${info.width}x${info.height}, ${Math.round(info.size / 1024)} kB`);
