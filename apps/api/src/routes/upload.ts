import type { FastifyPluginAsync } from "fastify";
import path from "node:path";
import fs from "node:fs";
import { processImageUpload } from "../services/image-upload.js";
import { isR2Configured } from "../lib/storage-r2.js";
import { assertSignupUploadRateLimit } from "../lib/signup-upload-rate.js";
import { SIGNUP_UPLOAD_KINDS } from "../services/image-upload.js";

const UPLOADS_DIR = path.resolve(process.cwd(), "uploads");

export const uploadRoutes: FastifyPluginAsync = async (app) => {
  const useR2 = isR2Configured();
  if (!useR2 && !fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  app.log.info({ storage: useR2 ? "cloudflare-r2" : "local-disk" }, "upload storage initialized");

  /** Public upload for charity signup wizard (optimized → R2). Rate-limited by IP. */
  app.post("/api/auth/signup/charity/upload", async (request, reply) => {
    const ip = String(request.ip || request.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
    if (!assertSignupUploadRateLimit(ip)) {
      return reply.code(429).send({ error: "Too many uploads. Please try again later." });
    }
    const query = request.query as Record<string, string | undefined>;
    const kind = (query.kind ?? "").trim().toLowerCase();
    if (!SIGNUP_UPLOAD_KINDS.has(kind)) {
      return reply.code(400).send({ error: "Invalid upload kind for signup" });
    }
    try {
      const result = await processImageUpload(request, kind);
      return result;
    } catch (e) {
      const err = e as Error & { statusCode?: number };
      return reply.code(err.statusCode || 500).send({ error: err.message || "Upload failed" });
    }
  });

  app.post(
    "/api/upload/image",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const query = request.query as Record<string, string | undefined>;
      const kind = (query.kind ?? "").trim().toLowerCase() || "misc";
      try {
        const result = await processImageUpload(request, kind);
        return result;
      } catch (e) {
        const err = e as Error & { statusCode?: number };
        return reply.code(err.statusCode || 500).send({ error: err.message || "Upload failed" });
      }
    }
  );
};
