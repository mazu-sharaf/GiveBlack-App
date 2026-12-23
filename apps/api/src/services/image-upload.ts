import type { FastifyRequest } from "fastify";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { optimizeUploadImage } from "./image-optimize.js";
import { isR2Configured, r2PutObject } from "../lib/storage-r2.js";

const UPLOADS_DIR = path.resolve(process.cwd(), "uploads");

/** Max raw upload before optimization (10 MB). */
export const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024;

type KindConfig = { folder: string; maxSidePx: number; jpegQuality: number; targetMaxBytes: number };

export const UPLOAD_KIND_CONFIG: Record<string, KindConfig> = {
  "donor-avatar": { folder: "profiles/donor", maxSidePx: 512, jpegQuality: 88, targetMaxBytes: 350_000 },
  "org-logo": { folder: "profiles/org", maxSidePx: 512, jpegQuality: 88, targetMaxBytes: 400_000 },
  "category-icon": { folder: "categories", maxSidePx: 256, jpegQuality: 85, targetMaxBytes: 120_000 },
  "org-cover": { folder: "profiles/org-cover", maxSidePx: 1600, jpegQuality: 86, targetMaxBytes: 1_200_000 },
  "campaign-cover": { folder: "campaigns/cover", maxSidePx: 1600, jpegQuality: 86, targetMaxBytes: 1_200_000 },
  "campaign-gallery": { folder: "campaigns/gallery", maxSidePx: 1280, jpegQuality: 85, targetMaxBytes: 900_000 },
  "community-post": { folder: "community/post", maxSidePx: 1280, jpegQuality: 85, targetMaxBytes: 900_000 },
  misc: { folder: "misc", maxSidePx: 1280, jpegQuality: 85, targetMaxBytes: 900_000 },
};

export const SIGNUP_UPLOAD_KINDS = new Set(["org-logo", "org-cover", "campaign-cover", "campaign-gallery"]);

const DEFAULT_KIND = "misc";

export function configForKind(raw: string | undefined): KindConfig {
  if (!raw) return UPLOAD_KIND_CONFIG[DEFAULT_KIND];
  const k = raw.trim().toLowerCase();
  return UPLOAD_KIND_CONFIG[k] ?? UPLOAD_KIND_CONFIG[DEFAULT_KIND];
}

export async function processImageUpload(
  request: FastifyRequest,
  kind: string
): Promise<{ url: string; filename: string }> {
  const cfg = configForKind(kind);
  const folder = cfg.folder;

  const file = await request.file();
  if (!file) {
    throw Object.assign(new Error("No file uploaded"), { statusCode: 400 });
  }

  const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"];
  const extLower = (path.extname(file.filename) || "").toLowerCase();
  const isOctetStream = file.mimetype === "application/octet-stream";
  const extAllowedWhenUnknown = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif"]);
  if (!allowed.includes(file.mimetype) && !(isOctetStream && extAllowedWhenUnknown.has(extLower))) {
    throw Object.assign(new Error("Only JPEG, PNG, WebP, GIF, HEIC and HEIF images are allowed"), { statusCode: 400 });
  }

  const chunks: Buffer[] = [];
  for await (const chunk of file.file) {
    chunks.push(chunk as Buffer);
  }
  const buffer = Buffer.concat(chunks);

  if (buffer.length > MAX_IMAGE_UPLOAD_BYTES) {
    throw Object.assign(new Error("File too large (max 10 MB)"), { statusCode: 400 });
  }

  let optimized: { buffer: Buffer; ext: ".jpg"; bytes: number };
  try {
    optimized = await optimizeUploadImage(buffer, {
      maxSidePx: cfg.maxSidePx,
      jpegQuality: cfg.jpegQuality,
      targetMaxBytes: cfg.targetMaxBytes,
    });
  } catch (e) {
    request.log.error({ err: e }, "image optimize failed");
    throw Object.assign(new Error("Unsupported image format. Please upload JPEG or PNG."), { statusCode: 400 });
  }

  const name = `${crypto.randomUUID()}${optimized.ext}`;
  const key = `${folder}/${name}`;

  if (isR2Configured()) {
    try {
      const { url } = await r2PutObject({
        key,
        body: optimized.buffer,
        contentType: "image/jpeg",
      });
      request.log.info(
        { key, kind, folder, originalBytes: buffer.length, optimizedBytes: optimized.buffer.length },
        "uploaded to r2"
      );
      return { url, filename: name };
    } catch (e) {
      request.log.error({ err: e }, "r2 upload failed");
      throw Object.assign(new Error("Image upload service is temporarily unavailable."), { statusCode: 502 });
    }
  }

  const destDir = path.join(UPLOADS_DIR, folder);
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
  fs.writeFileSync(path.join(destDir, name), optimized.buffer);
  return { url: `/uploads/${key}`, filename: name };
}
