#!/usr/bin/env node
// Optimizes a complete GiveBlack app icon into small favicon assets.
// Run: node scripts/build-favicon.mjs [input.jpg|png]

import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync, copyFileSync } from "node:fs";
import sharp from "sharp";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const input =
  process.argv[2] || resolve(repoRoot, "assets/images/icon.png");
const outDir = resolve(repoRoot, "assets/images");
const landingDir = "/var/www/giveblack-landing";
const orgDir = "/var/www/giveblack-org/public";
const adminIcon = resolve(repoRoot, "apps/admin/public/giveblack-icon.png");
const adminOg = resolve(repoRoot, "apps/admin/public/giveblack-og.png");
const orgOg = resolve(orgDir, "og-giveblack-org.png");

const OG_GREEN = { r: 28, g: 191, b: 114 };

if (!existsSync(input)) {
  console.error(`Input not found: ${input}`);
  process.exit(1);
}

const square = await sharp(input)
  .resize(1024, 1024, { fit: "cover", position: "centre" })
  .png({ compressionLevel: 2, effort: 1 })
  .toBuffer();

/** Full-quality source for OG composites (no palette). */
const hqSquare = square;

async function writePng(size, dest, { palette = true } = {}) {
  await sharp(square)
    .resize(size, size, { kernel: sharp.kernel.lanczos3 })
    .png({
      compressionLevel: 9,
      effort: 10,
      palette,
      colors: palette ? 32 : undefined,
    })
    .toFile(dest);
}

async function writeIco(dest) {
  const tmp32 = resolve(outDir, ".favicon-tmp-32.png");
  await writePng(32, tmp32);
  const { execSync } = await import("node:child_process");
  execSync(
    `convert "${tmp32}" -define icon:auto-resize=16,32,48 "${dest}"`,
    { stdio: "pipe" },
  );
  const { unlinkSync } = await import("node:fs");
  unlinkSync(tmp32);
}

async function writeOgImage(dest) {
  // Fill nearly the full 630px canvas height so the icon reads large in link previews.
  const iconSize = 620;
  const iconBuf = await sharp(hqSquare)
    .resize(iconSize, iconSize, { kernel: sharp.kernel.lanczos3 })
    .png({ compressionLevel: 2, effort: 1 })
    .toBuffer();

  await sharp({
    create: {
      width: 1200,
      height: 630,
      channels: 3,
      background: OG_GREEN,
    },
  })
    .composite([{ input: iconBuf, gravity: "center" }])
    .png({ compressionLevel: 4, effort: 2 })
    .toFile(dest);
}

await writePng(1024, resolve(outDir, "icon.png"), { palette: false });
await writePng(48, resolve(outDir, "favicon.png"));
await writePng(32, resolve(outDir, "favicon-32.png"));
await writePng(16, resolve(outDir, "favicon-16.png"));
await writeIco(resolve(outDir, "favicon.ico"));

await writePng(192, adminIcon);

async function syncAdminIcons() {
  const adminPublic = resolve(repoRoot, "apps/admin/public");
  await writePng(32, resolve(adminPublic, "favicon-32.png"));
  await writePng(16, resolve(adminPublic, "favicon-16.png"));
  await writeIco(resolve(adminPublic, "favicon.ico"));
  copyFileSync(
    resolve(adminPublic, "favicon.ico"),
    resolve(adminPublic, "favicon-gb.ico"),
  );
  await writePng(180, resolve(adminPublic, "apple-touch-icon.png"));
}

await syncAdminIcons();

async function syncWebIcons(targetDir) {
  if (!existsSync(targetDir)) return;
  await writePng(48, resolve(targetDir, "icon.png"));
  await writePng(180, resolve(targetDir, "apple-icon.png"));
  await writePng(32, resolve(targetDir, "favicon-32.png"));
  await writePng(16, resolve(targetDir, "favicon-16.png"));
  await writeIco(resolve(targetDir, "favicon.ico"));
  copyFileSync(
    resolve(targetDir, "favicon.ico"),
    resolve(targetDir, "favicon-green.ico"),
  );
  copyFileSync(
    resolve(targetDir, "favicon.ico"),
    resolve(targetDir, "favicon-gb.ico"),
  );
}

if (existsSync(landingDir)) {
  await syncWebIcons(resolve(landingDir, "app"));
  await syncWebIcons(resolve(landingDir, "public"));
  await writePng(48, resolve(landingDir, "images/favicon.png"));
  await writePng(192, resolve(landingDir, "src/assets/giveblack-app-icon.png"));
  await writePng(192, resolve(landingDir, "public/giveblack-app-icon-v2.png"));
  const landingOgV3 = resolve(landingDir, "public/og-giveblack-app-v3.png");
  await writeOgImage(landingOgV3);
  await writeOgImage(resolve(landingDir, "public/og-giveblack-app-v2.png"));
  await writeOgImage(resolve(landingDir, "public/og-giveblack-app.png"));
  await writeOgImage(resolve(outDir, "og-giveblack-app-v3.png"));
}

await syncWebIcons(orgDir);

const orgOgV2 = resolve(orgDir, "og-giveblack-org-v2.png");
await writeOgImage(resolve(outDir, "og-giveblack-app.png"));
await writeOgImage(adminOg);
await writeOgImage(orgOg);
await writeOgImage(orgOgV2);
const adminOgV2 = resolve(repoRoot, "apps/admin/public/giveblack-og-v2.png");
await writeOgImage(adminOgV2);

console.log("Optimized favicons written:");
for (const file of [
  "icon.png",
  "favicon.png",
  "favicon-32.png",
  "favicon-16.png",
  "favicon.ico",
]) {
  const { size } = await import("node:fs/promises").then((fs) =>
    fs.stat(resolve(outDir, file)).then((s) => ({ size: s.size })),
  );
  console.log(`  assets/images/${file} (${size} bytes)`);
}
for (const file of ["og-giveblack-app.png"]) {
  const { size } = await import("node:fs/promises").then((fs) =>
    fs.stat(resolve(outDir, file)).then((s) => ({ size: s.size })),
  );
  console.log(`  assets/images/${file} (${size} bytes)`);
}
if (existsSync(adminOg)) {
  const { size } = await import("node:fs/promises").then((fs) =>
    fs.stat(adminOg).then((s) => ({ size: s.size })),
  );
  console.log(`  apps/admin/public/giveblack-og.png (${size} bytes)`);
}
if (existsSync(orgOg)) {
  const { size } = await import("node:fs/promises").then((fs) =>
    fs.stat(orgOg).then((s) => ({ size: s.size })),
  );
  console.log(`  giveblack-org/public/og-giveblack-org.png (${size} bytes)`);
}
const landingOgV3 = resolve(landingDir, "public/og-giveblack-app-v3.png");
if (existsSync(landingOgV3)) {
  const { size } = await import("node:fs/promises").then((fs) =>
    fs.stat(landingOgV3).then((s) => ({ size: s.size })),
  );
  console.log(`  giveblack-landing/public/og-giveblack-app-v3.png (${size} bytes)`);
}
