#!/usr/bin/env node
// Builds GiveBlack app icon assets: white GB mark on theme green (#1cbf72).
// Does NOT touch Lottie splash animation assets (giveblack-splash-*.lottie/json).
// Run: node scripts/build-app-icon.mjs [mark.png|svg]

import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const outDir = resolve(repoRoot, "assets/images");

/** GiveBlack brand green */
const THEME_GREEN = { r: 28, g: 191, b: 114, alpha: 1 };
const CANVAS = 1024;
const MARK_RATIO = 0.62;

const defaults = [
  resolve(repoRoot, "assets/images/gb-icon-mark-source.png"),
  resolve(repoRoot, "App icon/gb icon.svg"),
];
const input = process.argv[2] || defaults.find((p) => existsSync(p));

if (!input) {
  console.error("Mark source not found. Pass a PNG/SVG path or add gb-icon-mark-source.png");
  process.exit(1);
}

const markSize = Math.round(CANVAS * MARK_RATIO);

/** White mark on transparent — from black-bg PNG or SVG. */
async function loadWhiteMark() {
  const resized = await sharp(input)
    .resize(markSize, markSize, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { data, info } = resized;
  const out = Buffer.alloc(info.width * info.height * 4);

  for (let i = 0; i < info.width * info.height; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const a = data[i * 4 + 3];
    const lum = (r + g + b) / 3;
    const opacity =
      input.endsWith(".svg") || a < 250
        ? Math.round(Math.min(255, a))
        : lum > 40
          ? Math.round(Math.min(255, lum * 1.15))
          : 0;
    out[i * 4] = 255;
    out[i * 4 + 1] = 255;
    out[i * 4 + 2] = 255;
    out[i * 4 + 3] = opacity;
  }

  return sharp(out, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

const whiteMark = await loadWhiteMark();

async function writeSquareIcon(filename, background) {
  await sharp({
    create: {
      width: CANVAS,
      height: CANVAS,
      channels: 4,
      background,
    },
  })
    .composite([{ input: whiteMark, gravity: "center" }])
    .png({ compressionLevel: 9, effort: 10 })
    .toFile(resolve(outDir, filename));
}

await writeSquareIcon("icon.png", THEME_GREEN);
await writeSquareIcon("android-icon-foreground.png", { r: 0, g: 0, b: 0, alpha: 0 });
await writeSquareIcon("android-icon-monochrome.png", { r: 0, g: 0, b: 0, alpha: 0 });

await sharp({
  create: {
    width: 512,
    height: 512,
    channels: 4,
    background: THEME_GREEN,
  },
})
  .composite([
    {
      input: await sharp(whiteMark)
        .resize(Math.round(512 * MARK_RATIO), Math.round(512 * MARK_RATIO), {
          fit: "contain",
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toBuffer(),
      gravity: "center",
    },
  ])
  .png({ compressionLevel: 9, effort: 10 })
  .toFile(resolve(outDir, "favicon.png"));

await sharp(resolve(outDir, "icon.png"))
  .resize(240, 240, { kernel: sharp.kernel.lanczos3 })
  .png({ compressionLevel: 9, effort: 10 })
  .toFile(resolve(outDir, "splash-icon.png"));

/** Native splash: white GB mark only (transparent), no green square tile. */
const SPLASH_MARK_PX = 512;
await sharp(whiteMark)
  .resize(SPLASH_MARK_PX, SPLASH_MARK_PX, {
    fit: "contain",
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .png({ compressionLevel: 9, effort: 10 })
  .toFile(resolve(outDir, "splash-mark.png"));

/** Android requires a splash icon slot — flat tiles matching the screen background (invisible). */
async function writeSolidSplash(filename, hex) {
  const normalized = hex.replace("#", "");
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  await sharp({
    create: {
      width: 48,
      height: 48,
      channels: 4,
      background: { r, g, b, alpha: 1 },
    },
  })
    .png({ compressionLevel: 9, effort: 10 })
    .toFile(resolve(outDir, filename));
}

await writeSolidSplash("splash-solid-light.png", "#1cbf72");
await writeSolidSplash("splash-solid-dark.png", "#131313");

console.log(`App icon assets written from ${input}:`);
console.log("  icon.png (1024, #1cbf72 background)");
console.log("  splash-solid-light.png / splash-solid-dark.png (Android flat bg tiles)");
console.log("  splash-mark.png (transparent white GB — optional)");
