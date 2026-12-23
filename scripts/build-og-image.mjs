#!/usr/bin/env node
// Builds 1200x630 Open Graph images from the GiveBlack app icon.
// Run: node scripts/build-og-image.mjs [input.jpg|png]

import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync, copyFileSync, mkdirSync } from "node:fs";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;
const THEME_GREEN = { r: 28, g: 191, b: 114, alpha: 1 };
const ICON_HEIGHT_RATIO = 0.88;

const input =
  process.argv[2] || resolve(repoRoot, "assets/images/app-icon-source.jpg");

if (!existsSync(input)) {
  console.error(`Input not found: ${input}`);
  process.exit(1);
}

const iconHeight = Math.round(OG_HEIGHT * ICON_HEIGHT_RATIO);
const icon = await sharp(input)
  .resize(iconHeight, iconHeight, { fit: "cover", position: "centre" })
  .png()
  .toBuffer();

const ogBuffer = await sharp({
  create: {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    channels: 4,
    background: THEME_GREEN,
  },
})
  .composite([{ input: icon, gravity: "centre" }])
  .png({ compressionLevel: 9, effort: 10 })
  .toBuffer();

const outputs = [
  resolve(repoRoot, "assets/images/og-image.png"),
  resolve(repoRoot, "apps/api/assets/og-image.png"),
  resolve(repoRoot, "apps/admin/public/giveblack-og.png"),
  "/var/www/giveblack-landing/public/og-giveblack-app.png",
  "/var/www/giveblack-landing/public/og-link-preview.png",
  "/var/www/giveblack-landing/public/og-image.png",
  "/var/www/giveblack-landing/images/og-image.png",
];

for (const dest of outputs) {
  mkdirSync(dirname(dest), { recursive: true });
  await sharp(ogBuffer).toFile(dest);
}

console.log(`OG image written (${OG_WIDTH}x${OG_HEIGHT}):`);
for (const dest of outputs) {
  const { size } = await import("node:fs/promises").then((fs) =>
    fs.stat(dest).then((s) => ({ size: s.size })),
  );
  console.log(`  ${dest} (${Math.round(size / 1024)} KB)`);
}
