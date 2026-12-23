import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { isAppVersionOlder } from "../lib/semver.js";
import {
  getConfiguredMinVersion,
  getStoreUrl,
  resolveLatestVersion,
} from "../lib/mobile-app-version.js";

const querySchema = z.object({
  platform: z.enum(["ios", "android"]),
  version: z.string().min(1).max(32),
});

export const mobileAppRoutes: FastifyPluginAsync = async (app) => {
  app.get("/api/mobile/update-check", async (request, reply) => {
    const parsed = querySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid platform or version" });
    }

    const { platform, version: currentVersion } = parsed.data;
    const latestVersion = await resolveLatestVersion(platform);
    const minVersion = getConfiguredMinVersion();
    const updateAvailable = isAppVersionOlder(currentVersion, latestVersion);
    const forceUpdate = minVersion
      ? isAppVersionOlder(currentVersion, minVersion)
      : false;

    reply.header("Cache-Control", "public, max-age=300, stale-while-revalidate=600");

    return {
      updateAvailable,
      forceUpdate,
      latestVersion,
      currentVersion,
      storeUrl: getStoreUrl(platform),
      message:
        "A new version of GiveBlack is available with improvements and bug fixes. Please update for the best experience.",
    };
  });
};
