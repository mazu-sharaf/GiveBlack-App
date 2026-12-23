import { randomInt } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { db, withTx } from "../lib/db.js";
import { syncOrganizationRaisedFromSucceededDonations } from "../lib/org-payout-hold.js";
import { broadcastChannel } from "../realtime/hub.js";
import { env } from "../config/env.js";
import { getStripe } from "../services/stripe.js";
import { stripeId } from "../lib/stripe-ids.js";
import { LEDGER_CTE, PAYMENT_RECORDS_CTE } from "../lib/ledger.js";
import { stripeCheckoutPaymentFields } from "../lib/stripe-payment-methods.js";
import { LIVE_SUBSCRIPTION_STATUSES, SUBSCRIPTION_EXPAND, upsertOrgSubscriptionFromStripe } from "../lib/org-subscription-sync.js";
import { sendEmail, isEmailConfigured, getEmailConfigError } from "../services/email.js";
import { optimizeUploadImage } from "../services/image-optimize.js";
import { scheduleR2Delete, scheduleR2DeleteMany } from "../lib/storage-r2.js";

const TABLES = new Set([
  "organizations",
  "categories",
  "campaigns",
  "campaign_images",
  "education_partners",
  "donations",
  "volunteers",
  "transactions",
  "donation_splits",
  "charity_requests",
  "community_campaigns",
  "community_campaign_updates",
  "community_campaign_donations",
  "community_campaign_reports",
  "profiles",
  "app_settings",
  "org_subscriptions",
  "ledger_entries",
  "staff_accounts",
  "users"
]);

function assertTable(table: string): string {
  if (!TABLES.has(table)) throw new Error(`Table not allowed: ${table}`);
  return table;
}

function assertColumn(column: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(column)) throw new Error(`Invalid column: ${column}`);
  return column;
}

const SENSITIVE_COLUMNS = new Set(["password_hash"]);

const MAX_ADMIN_EMAILS = 5;
const ADMIN_SUBSCRIPTION_TIERS = new Set(["growth", "institutional"]);

function adminPriceIdForTier(tier: string): string {
  if (tier === "growth") return env.STRIPE_PRICE_GROWTH;
  if (tier === "institutional") return env.STRIPE_PRICE_INSTITUTIONAL;
  throw new Error(`No price configured for tier ${tier}`);
}

function normalizeStripeAdminError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const msg = error.message || fallback;
  if (msg.includes("invalid-canceled-subscription-fields")) {
    return "This Stripe subscription is already canceled. Create a new subscription instead.";
  }
  if (msg.toLowerCase().includes("canceled subscription")) {
    return "This Stripe subscription is already canceled. Create a new subscription instead.";
  }
  return msg;
}

async function getAdminBccEmails(): Promise<Array<{ email: string }>> {
  const list: Array<{ email: string }> = [];
  if (env.ADMIN_EMAIL) list.push({ email: env.ADMIN_EMAIL });
  if (env.ADMIN_EMAIL_2) {
    const second = env.ADMIN_EMAIL_2.trim();
    if (second && !list.some((x) => x.email.toLowerCase() === second.toLowerCase())) {
      list.push({ email: second });
    }
  }
  const rows = await db.query("select email from admin_emails order by created_at asc");
  for (const row of rows.rows as { email: string }[]) {
    const e = row?.email?.trim?.();
    if (e && !list.some((x) => x.email.toLowerCase() === e.toLowerCase())) list.push({ email: e });
  }
  return list;
}

function assertSafeSelect(table: string, selectCols: string, role: string): void {
  if (table !== "users") return;
  if (selectCols === "*" && !["admin", "super_admin"].includes(role)) {
    throw new Error("Restricted: staff/manager cannot select * from users");
  }
  const cols = selectCols.split(",").map((c) => c.trim().replace(/^[a-z_]+\./i, "").split(/\s+/)[0]);
  for (const col of cols) {
    if (SENSITIVE_COLUMNS.has(col)) {
      throw new Error(`Restricted: column ${col} is not accessible`);
    }
  }
}

export const adminCompatRoutes: FastifyPluginAsync = async (app) => {
  app.post("/api/admin/auth/google/verify", async (request, reply) => {
    const body = (request.body ?? {}) as { idToken?: string };
    const idToken = String(body.idToken || "").trim();
    if (!idToken) return reply.code(400).send({ error: "idToken required" });
    if (!env.ADMIN_GOOGLE_CLIENT_ID) {
      return reply.code(503).send({ error: "Google admin login is not configured on the server" });
    }

    const { OAuth2Client } = await import("google-auth-library");
    const client = new OAuth2Client(env.ADMIN_GOOGLE_CLIENT_ID);
    let payload: any;
    try {
      const ticket = await client.verifyIdToken({ idToken, audience: env.ADMIN_GOOGLE_CLIENT_ID });
      payload = ticket.getPayload();
    } catch {
      return reply.code(401).send({ error: "Invalid Google token" });
    }
    const email = String(payload?.email || "").toLowerCase().trim();
    const sub = String(payload?.sub || "").trim();
    const name = String(payload?.name || payload?.email || "").trim();
    if (!email || !sub) return reply.code(401).send({ error: "Invalid Google token" });

    const res = await db.query(
      "select id, email, role, full_name, disabled_at from users where lower(email) = $1 limit 1",
      [email]
    );
    if (!res.rowCount) {
      return reply.code(403).send({ error: "Email is not authorized for admin access. Unauthorized access is prohibited." });
    }
    const row = res.rows[0] as { id: string; email: string; role: string; full_name: string | null; disabled_at: string | null };
    if (row.disabled_at) return reply.code(403).send({ error: "Account disabled" });
    if (!["admin", "super_admin", "manager", "staff"].includes(row.role)) {
      return reply.code(403).send({ error: "Email is not authorized for admin access. Unauthorized access is prohibited." });
    }

    await db.query(
      "update users set admin_oauth_provider = 'google', admin_oauth_sub = $2, updated_at = now() where id = $1",
      [row.id, sub]
    );
    if (!row.full_name && name) {
      await db.query("update users set full_name = $2, updated_at = now() where id = $1", [row.id, name]);
    }

    const token = app.jwt.sign({ role: row.role, email: row.email }, { sub: row.id, expiresIn: "12h" });
    return { success: true, token, role: row.role, name: row.full_name || name || row.email, email: row.email };
  });

  app.post("/api/admin/login", async (request, reply) => {
    return reply.code(410).send({
      error: "Password login is disabled. Use Google sign-in or Email OTP.",
    });
  });

  app.post("/api/admin/login/otp/start", async (request, reply) => {
    const body = (request.body ?? {}) as { email?: string };
    const email = String(body.email || "").toLowerCase().trim();
    const warning = "Email is not authorized for admin access. Unauthorized access is prohibited.";
    if (!email) return reply.code(400).send({ error: "email required" });

    const res = await db.query(
      "select id, email, role, disabled_at from users where lower(email) = $1 limit 1",
      [email]
    );
    if (!res.rowCount) return reply.code(403).send({ error: warning });
    const row = res.rows[0] as { id: string; role: string; disabled_at: string | null };
    if (row.disabled_at) return reply.code(403).send({ error: warning });
    if (!["admin", "super_admin", "manager", "staff"].includes(row.role)) return reply.code(403).send({ error: warning });

    const code = String(randomInt(100000, 1000000));
    const bcrypt = await import("bcryptjs");
    const hash = await bcrypt.default.hash(code, 12);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    await db.query(
      "update users set admin_otp_code_hash = $2, admin_otp_expires_at = $3::timestamptz, admin_otp_attempts = 0, updated_at = now() where id = $1",
      [row.id, hash, expiresAt]
    );
    // send email
    try {
      const { emailLayout } = await import("../services/email-template.js");
      await sendEmail({
        to: email,
        subject: "Your GiveBlack admin login code",
        html: emailLayout(
          `<h2 style=\"color:#ffffff;margin:0 0 8px 0;font-size:22px;\">Admin login code</h2>
           <p style=\"color:#cccccc;margin:0 0 16px 0;font-size:16px;\">Use this code to sign in:</p>
           <p style=\"font-size:28px;font-weight:800;color:#ffffff;letter-spacing:2px;margin:0 0 16px 0;\">${code}</p>
           <p style=\"color:#999999;font-size:13px;\">This code expires in 10 minutes.</p>`
        ),
        tags: ["giveblack", "admin-otp"],
      });
    } catch (e) {
      request.log.error({ err: e, email }, "admin otp email send failed");
      return reply.code(500).send({ error: "Failed to send login code. Please try again." });
    }
    return {
      success: true,
      message: "A one-time code has been sent to your email.",
    };
  });

  app.post("/api/admin/login/otp/verify", async (request, reply) => {
    const body = (request.body ?? {}) as { email?: string; code?: string };
    const email = String(body.email || "").toLowerCase().trim();
    const code = String(body.code || "").trim();
    if (!email || !code) return reply.code(400).send({ error: "email and code required" });

    const res = await db.query(
      "select id, email, role, full_name, disabled_at, admin_otp_code_hash, admin_otp_expires_at, admin_otp_attempts from users where lower(email) = $1 limit 1",
      [email]
    );
    // generic error message to avoid enumeration
    const denyMsg =
      "Invalid or expired code. Unauthorized access is prohibited.";
    if (!res.rowCount) return reply.code(401).send({ error: denyMsg });
    const row = res.rows[0] as any;
    if (row.disabled_at) return reply.code(403).send({ error: denyMsg });
    if (!["admin", "super_admin", "manager", "staff"].includes(row.role)) return reply.code(403).send({ error: denyMsg });

    const attempts = Number(row.admin_otp_attempts || 0);
    if (attempts >= 8) return reply.code(429).send({ error: "Too many attempts. Try again later." });
    const exp = row.admin_otp_expires_at ? new Date(row.admin_otp_expires_at).getTime() : 0;
    if (!exp || Date.now() > exp) return reply.code(401).send({ error: denyMsg });
    if (!row.admin_otp_code_hash) return reply.code(401).send({ error: denyMsg });
    const bcrypt = await import("bcryptjs");
    const ok = await bcrypt.default.compare(code, row.admin_otp_code_hash);
    if (!ok) {
      await db.query("update users set admin_otp_attempts = admin_otp_attempts + 1 where id = $1", [row.id]);
      return reply.code(401).send({ error: denyMsg });
    }

    await db.query(
      "update users set admin_otp_code_hash = null, admin_otp_expires_at = null, admin_otp_attempts = 0, updated_at = now() where id = $1",
      [row.id]
    );

    const token = app.jwt.sign({ role: row.role, email: row.email }, { sub: row.id, expiresIn: "12h" });
    return { success: true, token, role: row.role, name: row.full_name || row.email, email: row.email };
  });

  app.post(
    "/api/admin/db/query",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager", "staff")] },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as {
          table: string;
          select?: string;
          filters?: Array<{ column: string; op: "eq" | "ilike"; value: unknown }>;
          order?: { column: string; ascending?: boolean };
          limit?: number;
          offset?: number;
          single?: boolean;
          count?: "exact";
          head?: boolean;
          orRaw?: string;
        };
        const table = assertTable(body.table);
        const baseAlias = table === "community_campaigns" ? "cc" : null;
        const values: unknown[] = [];
        const where: string[] = [];
        for (const f of body.filters ?? []) {
          const col = assertColumn(f.column);
          values.push(f.value);
          const idx = values.length;
          const ref = baseAlias ? `${baseAlias}.${col}` : col;
          if (f.op === "ilike") where.push(`${ref} ilike $${idx}`);
          else where.push(`${ref} = $${idx}`);
        }
        if (body.orRaw) {
          const pieces = String(body.orRaw)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const orParts: string[] = [];
          for (const piece of pieces) {
            const match = /^([a-zA-Z_][a-zA-Z0-9_]*)\.ilike\.\%(.*)\%$/.exec(piece);
            if (!match) continue;
            const [, col, needle] = match;
            assertColumn(col);
            values.push(`%${needle}%`);
            const ref = baseAlias ? `${baseAlias}.${col}` : col;
            orParts.push(`${ref} ilike $${values.length}`);
          }
          if (orParts.length) where.push(`(${orParts.join(" or ")})`);
        }
        const userRole = (request.user as { role?: string })?.role || "";
        const uid = String((request.user as { sub?: string } | undefined)?.sub || "");
        const isAdmin = ["admin", "super_admin"].includes(userRole);
        if (!isAdmin) {
          const { getEffectiveAdminPermissions } = await import("../services/admin-permissions.js");
          const perms = uid ? await getEffectiveAdminPermissions(uid) : null;
          if (table === "app_settings" && perms && !perms.canAccessSettings) {
            return reply.code(403).send({ data: null, error: { message: "Forbidden" }, count: null });
          }
          if (table === "users" && perms && !perms.canManageUsers) {
            return reply.code(403).send({ data: null, error: { message: "Forbidden" }, count: null });
          }
        }
        let selectCols = "*";
        if (body.select && body.select.trim().length && body.select.trim() !== "*") {
          const parts = body.select.split(",").map((s) => s.trim()).filter(Boolean);
          const validatedParts: string[] = [];
          for (const part of parts) {
            if (part.includes("(")) continue;
            const cleaned = part.replace(/^[a-z_]+\./i, "");
            if (/^[a-zA-Z_][a-zA-Z0-9_]*(\s+as\s+[a-zA-Z_][a-zA-Z0-9_]*)?$/i.test(cleaned)) {
              validatedParts.push(part);
            }
          }
          selectCols = validatedParts.length ? validatedParts.join(", ") : "*";
        }
        assertSafeSelect(table, selectCols, userRole);
        let sql = `select ${selectCols} from ${table}`;
        const wantsCommunityCategory =
          table === "community_campaigns" &&
          typeof body.select === "string" &&
          body.select.includes("community_campaign_categories(name)");
        if (wantsCommunityCategory) {
          sql = `select cc.*, jsonb_build_object('name', cat.name) as community_campaign_categories
                 from community_campaigns cc
                 left join categories cat on cat.id = cc.category_id`;
        }
        if (where.length) sql += ` where ${where.join(" and ")}`;
        if (body.order) {
          const col = assertColumn(body.order.column);
          const ref = baseAlias ? `${baseAlias}.${col}` : col;
          sql += ` order by ${ref} ${body.order.ascending === false ? "desc" : "asc"}`;
        }
        if (body.limit && Number.isFinite(body.limit)) {
          sql += ` limit ${Math.max(1, Math.min(body.limit, 1000))}`;
        }
        if (body.offset && Number.isFinite(body.offset)) {
          sql += ` offset ${Math.max(0, body.offset)}`;
        }

        const result = await db.query(sql, values);
        let count: number | null = null;
        if (body.count === "exact") {
          const countFrom = baseAlias ? `${table} ${baseAlias}` : table;
          const countSql = `select count(*)::int as c from ${countFrom}${where.length ? ` where ${where.join(" and ")}` : ""}`;
          const countRes = await db.query(countSql, values);
          count = Number(countRes.rows[0]?.c ?? 0);
        }
        if (body.head) {
          return { data: null, error: null, count };
        }
        const data = body.single ? result.rows[0] ?? null : result.rows;
        return { data, error: null, count };
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : "Query failed";
        return reply.code(400).send({ data: null, error: { message: msg }, count: null });
      }
    }
  );

  app.post(
    "/api/admin/db/mutate",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager")] },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as {
          table: string;
          operation: "insert" | "update" | "delete" | "upsert";
          data?: Record<string, unknown> | Record<string, unknown>[];
          filters?: Array<{ column: string; op: "eq"; value: unknown }>;
          single?: boolean;
          returning?: boolean;
          onConflict?: string;
        };
        const table = assertTable(body.table);
        const userRole = (request.user as { role?: string })?.role || "";
        const isAdmin = ["admin", "super_admin"].includes(userRole);
        const uid = String((request.user as { sub?: string } | undefined)?.sub || "");
        const { getEffectiveAdminPermissions } = await import("../services/admin-permissions.js");
        const perms = uid ? await getEffectiveAdminPermissions(uid) : null;

        const ADMIN_ONLY_TABLES = new Set(["users", "staff_accounts", "app_settings", "education_partners"]);
        if (ADMIN_ONLY_TABLES.has(table) && !isAdmin) {
          return reply.code(403).send({ data: null, error: { message: `Only admins can modify ${table}` } });
        }

        // Permission-gated tables (even for managers).
        if (!isAdmin && perms) {
          if (table === "app_settings" && !perms.canAccessSettings) {
            return reply.code(403).send({ data: null, error: { message: "Forbidden" } });
          }
          if (table === "org_subscriptions" && !perms.canManagePayments) {
            return reply.code(403).send({ data: null, error: { message: "Forbidden" } });
          }
          if (table === "users" && !perms.canManageUsers) {
            return reply.code(403).send({ data: null, error: { message: "Forbidden" } });
          }
        }

        if (table === "users") {
          if (body.operation === "delete") {
            return reply.code(403).send({ data: null, error: { message: "Use /api/admin/staff endpoint to delete users" } });
          }
          const rowData = (body.data ?? {}) as Record<string, unknown>;
          const BLOCKED_USER_COLS = new Set(["password_hash", "email"]);
          for (const col of Object.keys(rowData)) {
            if (BLOCKED_USER_COLS.has(col)) {
              return reply.code(403).send({ data: null, error: { message: `Cannot modify ${col} via this endpoint` } });
            }
          }
          if (rowData.role !== undefined) {
            if (!isAdmin && perms && !perms.canChangeRoles) {
              return reply.code(403).send({ data: null, error: { message: "Forbidden" } });
            }
            if (["admin", "super_admin"].includes(String(rowData.role))) {
              return reply.code(403).send({ data: null, error: { message: "Cannot assign admin/super_admin via this endpoint" } });
            }
          }
        }
        const filters = body.filters ?? [];
        const filterParts: string[] = [];
        const values: unknown[] = [];
        for (const f of filters) {
          const col = assertColumn(f.column);
          values.push(f.value);
          filterParts.push(`${col} = $${values.length}`);
        }
        let sql = "";
        if (body.operation === "upsert") {
          const rows = Array.isArray(body.data) ? body.data : [body.data ?? {}];
          if (!rows.length) throw new Error("Missing upsert data");
          const first = rows[0];
          const columns = Object.keys(first).map(assertColumn);
          if (!columns.length) throw new Error("Upsert row is empty");
          const placeholders: string[] = [];
          for (const row of rows) {
            const rowObj = row as Record<string, unknown>;
            const p = columns.map((c) => {
              values.push(rowObj[c] ?? null);
              return `$${values.length}`;
            });
            placeholders.push(`(${p.join(",")})`);
          }
          const conflictCol = body.onConflict ? assertColumn(body.onConflict) : columns[0];
          const updateSets = columns
            .filter((c) => c !== conflictCol)
            .map((c) => `${c} = excluded.${c}`)
            .join(", ");
          sql = `insert into ${table} (${columns.join(",")}) values ${placeholders.join(",")}`;
          if (updateSets) {
            sql += ` on conflict (${conflictCol}) do update set ${updateSets}`;
          } else {
            sql += ` on conflict (${conflictCol}) do nothing`;
          }
        } else if (body.operation === "insert") {
          const rows = Array.isArray(body.data) ? body.data : [body.data ?? {}];
          if (!rows.length) throw new Error("Missing insert data");
          const first = rows[0];
          const columns = Object.keys(first).map(assertColumn);
          if (!columns.length) throw new Error("Insert row is empty");
          const placeholders: string[] = [];
          for (const row of rows) {
            const rowObj = row as Record<string, unknown>;
            const p = columns.map((c) => {
              values.push(rowObj[c] ?? null);
              return `$${values.length}`;
            });
            placeholders.push(`(${p.join(",")})`);
          }
          sql = `insert into ${table} (${columns.join(",")}) values ${placeholders.join(",")}`;
        } else if (body.operation === "update") {
          const row = (body.data ?? {}) as Record<string, unknown>;
          const columns = Object.keys(row).map(assertColumn);
          if (!columns.length) throw new Error("Update data is empty");
          const sets = columns.map((c) => {
            values.push(row[c] ?? null);
            return `${c} = $${values.length}`;
          });
          sql = `update ${table} set ${sets.join(", ")}`;
          if (filterParts.length) sql += ` where ${filterParts.join(" and ")}`;
        } else {
          sql = `delete from ${table}`;
          if (filterParts.length) sql += ` where ${filterParts.join(" and ")}`;
        }

        let prevCampaign: { id: string; status: string; organization_id: string; title: string } | null = null;
        // Map of image columns to capture per table, used for delete-old-on-replace cleanup on R2.
        const IMAGE_COLS_BY_TABLE: Record<string, string[]> = {
          campaigns:                 ["main_image_url"],
          organizations:             ["image_url", "cover_image_url"],
          categories:                ["image_url"],
          campaign_images:           ["image_url"],
          community_campaigns:       ["main_image_url"],
          community_campaign_images: ["image_url"],
        };
        const imageCols = IMAGE_COLS_BY_TABLE[table] ?? [];
        let oldImageUrls: string[] = [];
        if (table === "campaigns" && body.operation === "update") {
          const idFilter = filters.find((f) => f.column === "id" && f.op === "eq");
          if (idFilter?.value != null && String(idFilter.value).length > 0) {
            const prevRes = await db.query(
              `select id, status, organization_id, title from campaigns where id = $1`,
              [idFilter.value]
            );
            const pr = prevRes.rows[0] as
              | { id: string; status: string; organization_id: string; title: string }
              | undefined;
            if (pr) prevCampaign = pr;
          }
        }
        // Capture old image URLs for update/delete so we can clean R2 afterwards.
        if (imageCols.length && (body.operation === "update" || body.operation === "delete") && filterParts.length) {
          try {
            const selectCols = imageCols.join(", ");
            const prevImgRes = await db.query(
              `select ${selectCols} from ${table} where ${filterParts.join(" and ")}`,
              values.slice(0, filterParts.length),
            );
            for (const row of prevImgRes.rows as Record<string, string | null>[]) {
              for (const col of imageCols) {
                const v = row[col];
                if (v) oldImageUrls.push(v);
              }
            }
          } catch (e) {
            request.log.warn({ err: e, table }, "could not capture old image URLs for cleanup");
          }
        }

        if (body.returning) sql += " returning *";
        const result = await db.query(sql, values);

        if (table === "campaigns" && body.operation === "update" && prevCampaign) {
          const rowData = (Array.isArray(body.data) ? body.data[0] : body.data) as Record<string, unknown> | undefined;
          const newStatus =
            rowData && rowData.status !== undefined ? String(rowData.status) : undefined;
          if (prevCampaign.status === "pending_review" && newStatus === "active") {
            const { notifyCampaignWentLive } = await import("../services/user-push.js");
            void notifyCampaignWentLive({
              campaignId: prevCampaign.id,
              orgId: prevCampaign.organization_id,
              title: prevCampaign.title,
            }).catch((err) => console.error("[admin] notifyCampaignWentLive", err));
          } else if (prevCampaign.status === "pending_review" && newStatus && newStatus !== "active") {
            const { notifyCampaignReviewOutcome } = await import("../services/user-push.js");
            void notifyCampaignReviewOutcome({
              campaignId: prevCampaign.id,
              orgId: prevCampaign.organization_id,
              title: prevCampaign.title,
              newStatus,
            }).catch((err) => console.error("[admin] notifyCampaignReviewOutcome", err));
          }
        }

        if (table === "organizations" || table === "campaigns") {
          broadcastChannel("campaign_updates", "campaign.changed", {
            table,
            operation: body.operation
          });
        }

        // R2 cleanup: delete old image objects when they were replaced or the row was deleted.
        if (oldImageUrls.length) {
          if (body.operation === "delete") {
            scheduleR2DeleteMany(oldImageUrls);
            // On row delete, also clear gallery rows attached to the deleted row.
            if (table === "campaigns") {
              const idFilter = filters.find((f) => f.column === "id" && f.op === "eq");
              if (idFilter?.value != null) {
                try {
                  const galleryRes = await db.query<{ image_url: string | null }>(
                    "select image_url from campaign_images where campaign_id = $1",
                    [idFilter.value],
                  );
                  scheduleR2DeleteMany(galleryRes.rows.map((r) => r.image_url));
                  await db.query("delete from campaign_images where campaign_id = $1", [idFilter.value]);
                } catch (e) {
                  request.log.warn({ err: e }, "campaign gallery cleanup failed");
                }
              }
            }
          } else if (body.operation === "update") {
            const rowData = (Array.isArray(body.data) ? body.data[0] : body.data) as Record<string, unknown> | undefined;
            if (rowData) {
              const newByCol: Record<string, string | null> = {};
              for (const c of imageCols) {
                if (rowData[c] !== undefined) newByCol[c] = (rowData[c] as string | null) ?? null;
              }
              // For each old URL, schedule deletion only if the corresponding column is changing
              // to a different value. We don't have per-row precision here (filters could match >1 row),
              // but in admin UI mutations the filter is always a single id.
              try {
                const selectCols = imageCols.join(", ");
                const stillRes = await db.query(
                  `select ${selectCols} from ${table} where ${filterParts.join(" and ")}`,
                  values.slice(0, filterParts.length),
                );
                const stillUrls = new Set<string>();
                for (const row of stillRes.rows as Record<string, string | null>[]) {
                  for (const c of imageCols) if (row[c]) stillUrls.add(row[c] as string);
                }
                const toDelete = oldImageUrls.filter((u) => !stillUrls.has(u));
                scheduleR2DeleteMany(toDelete);
              } catch (e) {
                request.log.warn({ err: e }, "post-update image diff failed");
              }
            }
          }
        }

        return {
          data: body.returning ? (body.single ? result.rows[0] ?? null : result.rows) : null,
          error: null
        };
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : "Mutation failed";
        return reply.code(400).send({ data: null, error: { message: msg } });
      }
    }
  );

  app.get(
    "/api/admin/ledger",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const q = request.query as Record<string, string>;
      const page = Math.max(1, parseInt(q.page || "1", 10));
      const limit = Math.min(100, Math.max(1, parseInt(q.limit || "50", 10)));
      const offset = (page - 1) * limit;
      const values: unknown[] = [];
      const where: string[] = [];
      if (q.account_type) {
        values.push(q.account_type);
        where.push(`account_type = $${values.length}`);
      }
      const w = where.length ? `where ${where.join(" and ")}` : "";
      const countRes = await db.query(`with ${LEDGER_CTE} select count(*)::int as c from ledger ${w}`, values);
      const total = Number(countRes.rows[0]?.c ?? 0);
      const result = await db.query(
        `with ${LEDGER_CTE}
         select l.donation_id || '-' || l.account_type as id, l.*, o.name as org_name
         from ledger l left join organizations o on o.id = l.org_id
         ${w} order by l.created_at desc, l.donation_id, l.account_type
         limit $${values.length + 1} offset $${values.length + 2}`,
        [...values, limit, offset]
      );
      const sumRes = await db.query(
        `with ${LEDGER_CTE} select account_type, coalesce(sum(amount), 0)::numeric as total from ledger group by account_type`
      );
      const summary: Record<string, number> = { platform: 0, org: 0, endowment: 0, ecosystem: 0 };
      for (const row of sumRes.rows) {
        const acct = String(row.account_type || "");
        if (acct in summary) summary[acct] = Number(row.total || 0);
      }
      return { entries: result.rows, total, page, limit, totalPages: Math.ceil(total / limit), summary };
    }
  );

  /** Everything the admin home page shows, in one read. */
  app.get(
    "/api/admin/overview",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager", "staff")] },
    async () => {
      const kept = "(d.amount - coalesce(d.refunded_amount, 0))";
      const orgJoin = `left join campaigns c on c.id = d.campaign_id
         left join organizations o on o.id = coalesce(d.org_id, c.organization_id)`;
      const [totals, daily, attention, plans, recent, orgs, donors] = await Promise.all([
        db.query(
          `select coalesce(sum(${kept}), 0) as all_time, count(*)::int as all_time_count,
             coalesce(sum(${kept}) filter (where d.created_at >= now() - interval '30 days'), 0) as last_30,
             count(*) filter (where d.created_at >= now() - interval '30 days')::int as last_30_count,
             coalesce(sum(${kept}) filter (where d.created_at >= now() - interval '60 days' and d.created_at < now() - interval '30 days'), 0) as prev_30,
             count(distinct lower(coalesce(d.donor_email, d.user_email, d.user_id::text)))::int as donors,
             coalesce(sum(d.platform_fee_amount), 0) as platform_fees
           from donations d where d.status = 'succeeded'`
        ),
        db.query(
          `select to_char(day, 'YYYY-MM-DD') as date, coalesce(sum(${kept}), 0) as amount, count(d.id)::int as count
           from generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') day
           left join donations d on d.status = 'succeeded' and d.created_at >= day and d.created_at < day + interval '1 day'
           group by day order by day`
        ),
        db.query(
          `select
             (select count(*) from charity_requests where status = 'pending')::int as charity_requests,
             (select count(*) from volunteers where status = 'pending')::int as volunteers,
             (select count(*) from community_campaigns where verification_status = 'pending')::int as community_campaigns,
             (select count(*) from donations where payout_transfer_status = 'disputed' or fund_slice_transfer_status = 'disputed')::int as disputes,
             (select count(*) from payout_batches where status = 'pending' and created_at < now() - interval '10 minutes')::int as unconfirmed_payouts,
             (select count(*) from payout_batches b where b.status = 'failed' and not exists
               (select 1 from payout_batches n where n.org_id = b.org_id and n.created_at > b.created_at))::int as failed_payouts,
             (select count(*) from org_subscriptions where status in ('past_due', 'unpaid'))::int as failed_plan_payments,
             (select count(distinct o.id) from donations d ${orgJoin}
               where d.status = 'succeeded' and d.payout_transfer_status = 'in_hold' and d.payout_release_at <= now()
                 and coalesce(o.payouts_enabled, false) = false and o.id is not null)::int as orgs_without_bank`
        ),
        db.query(
          `select tier, count(*)::int as count from org_subscriptions
           where status = 'active' and stripe_subscription_id is not null and tier <> 'free' group by tier`
        ),
        db.query(
          `select d.id, d.amount, d.refunded_amount, d.status, d.created_at, o.name as org_name,
             case when d.is_anonymous then 'Anonymous' else coalesce(d.donor_name, u.full_name, 'Unknown') end as donor_name
           from donations d left join users u on u.id = d.user_id ${orgJoin}
           where d.status in ('succeeded', 'refunded') order by d.created_at desc limit 6`
        ),
        db.query(
          `select o.id, o.name, sum(${kept}) as amount, count(*)::int as count
           from donations d ${orgJoin} where d.status = 'succeeded' and o.id is not null
           group by o.id, o.name order by 3 desc limit 6`
        ),
        db.query(
          `select max(coalesce(d.donor_name, u.full_name, 'Unknown')) as name,
             lower(coalesce(d.donor_email, d.user_email, u.email)) as email, sum(${kept}) as amount, count(*)::int as count
           from donations d left join users u on u.id = d.user_id
           where d.status = 'succeeded' and not d.is_anonymous and coalesce(d.donor_email, d.user_email, u.email) is not null
           group by 2 order by 3 desc limit 6`
        ),
      ]);
      const t = totals.rows[0];
      const money = <T extends { amount: unknown }>(rows: T[]) => rows.map((r) => ({ ...r, amount: Number(r.amount) }));
      return {
        totals: {
          all_time: Number(t.all_time),
          all_time_count: t.all_time_count,
          last_30: Number(t.last_30),
          last_30_count: t.last_30_count,
          prev_30: Number(t.prev_30),
          donors: t.donors,
          platform_fees: Number(t.platform_fees),
        },
        daily: money(daily.rows),
        attention: attention.rows[0],
        plans: plans.rows,
        recent: money(recent.rows).map((r) => ({ ...r, refunded_amount: Number(r.refunded_amount || 0) })),
        top_orgs: money(orgs.rows),
        top_donors: money(donors.rows),
      };
    }
  );

  app.get(
    "/api/admin/payment-records",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager")] },
    async (request) => {
      const q = request.query as Record<string, string>;
      const page = Math.max(1, parseInt(q.page || "1", 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(q.limit || "50", 10) || 50));
      const values: unknown[] = [];
      const where: string[] = [];
      if (q.type) {
        values.push(q.type);
        where.push(`type = $${values.length}`);
      }
      if (q.status) {
        values.push(q.status);
        where.push(`status = $${values.length}`);
      }
      if (q.search?.trim()) {
        values.push(`%${q.search.trim()}%`);
        const n = `$${values.length}`;
        where.push(`(reference ilike ${n} or org_name ilike ${n} or party ilike ${n} or detail ilike ${n})`);
      }
      const w = where.length ? `where ${where.join(" and ")}` : "";
      const [rows, totals] = await Promise.all([
        db.query(
          `with ${PAYMENT_RECORDS_CTE}
           select * from records ${w} order by created_at desc, id limit ${limit} offset ${(page - 1) * limit}`,
          values
        ),
        db.query(
          `with ${PAYMENT_RECORDS_CTE}
           select count(*)::int as c,
             coalesce(sum(amount - refunded) filter (where status = 'succeeded' and amount > 0), 0)::numeric as money_in,
             coalesce(-sum(amount) filter (where status = 'succeeded' and type = 'payout'), 0)::numeric as paid_out,
             coalesce(sum(refunded), 0)::numeric as refunded
           from records ${w}`,
          values
        ),
      ]);
      const t = totals.rows[0];
      return {
        records: rows.rows.map((r) => ({ ...r, amount: Number(r.amount), refunded: Number(r.refunded) })),
        total: t.c,
        page,
        totalPages: Math.max(1, Math.ceil(t.c / limit)),
        totals: { money_in: Number(t.money_in), paid_out: Number(t.paid_out), refunded: Number(t.refunded) },
      };
    }
  );

  app.get(
    "/api/admin/subscriptions",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async () => {
      const result = await db.query(
        `select distinct on (s.org_id) s.*,
                o.name as org_name,
                o.contact_email as org_contact_email
         from org_subscriptions s
         left join organizations o on o.id = s.org_id
         order by
           s.org_id,
           case when s.status in ('active', 'trialing') and s.tier <> 'free' then 0
                when s.status in ('past_due', 'unpaid') then 1 else 2 end,
           s.created_at desc`
      );
      const subscriptions = result.rows.map((row: Record<string, unknown>) => ({
        ...row,
        org: row.org_name ? { name: row.org_name as string, contact_email: row.org_contact_email as string } : null,
      }));
      return { subscriptions };
    }
  );

  app.get(
    "/api/admin/payment-metrics",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager", "staff")] },
    async (request) => {
      const q = request.query as Record<string, string>;
      const range = String(q.range || "all_time");
      const where: string[] = ["d.status = 'succeeded'"];
      const vals: unknown[] = [];

      const addFrom = (iso: string) => {
        vals.push(iso);
        where.push(`d.created_at >= $${vals.length}::timestamptz`);
      };

      if (range === "last_7d") addFrom(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());
      else if (range === "last_30d") addFrom(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
      else if (range === "month") {
        // month-to-date in DB timezone
        where.push(`d.created_at >= date_trunc('month', now())`);
      }

      const w = where.length ? `where ${where.join(" and ")}` : "";

      // Donations: amounts + education reinvest (stored on donations).
      const donRes = await db.query(
        `select
           coalesce(sum(d.amount), 0)::numeric as gross_donations,
           coalesce(sum(d.reinvest_amount), 0)::numeric as education_total,
           coalesce(sum(d.partner_reinvest_amount), 0)::numeric as education_partner_total,
           coalesce(sum(d.general_reinvest_amount), 0)::numeric as education_general_total,
           count(*)::int as donation_count
         from donations d
         ${w}`,
        vals
      );
      const don = (donRes.rows[0] as any) || {};

      // Platform fee: not stored; compute from policy (3% of donation amount).
      // Keep this server-side so the admin dashboard has a single source-of-truth.
      const platformFee = Number(don.gross_donations || 0) * 0.03;
      const education = Number(don.education_total || 0);
      const gross = Number(don.gross_donations || 0);
      const toOrgsBeforeProcessor = Math.max(0, gross - platformFee - education);

      // Ledger totals (if populated) give endowment/ecosystem/platform/org accounting.
      // These can be used to validate donation policy totals over time.
      const ledgerWhere =
        range === "last_7d"
          ? `where created_at >= now() - interval '7 days'`
          : range === "last_30d"
            ? `where created_at >= now() - interval '30 days'`
            : range === "month"
              ? `where created_at >= date_trunc('month', now())`
              : "";
      const ledgerRes = await db.query(
        `with ${LEDGER_CTE} select account_type, coalesce(sum(amount), 0)::numeric as total
         from ledger
         ${ledgerWhere}
         group by account_type`
      );
      const ledger: Record<string, number> = {};
      for (const row of ledgerRes.rows as any[]) {
        const k = String(row.account_type || "").trim();
        ledger[k] = Number(row.total || 0);
      }

      // Subscription revenue from Stripe webhooks (invoice.paid → subscription_payments).
      const subWhere =
        range === "last_7d"
          ? `where paid_at >= now() - interval '7 days'`
          : range === "last_30d"
            ? `where paid_at >= now() - interval '30 days'`
            : range === "month"
              ? `where paid_at >= date_trunc('month', now())`
              : "";
      const subRes = await db.query(
        `select coalesce(sum(amount), 0)::numeric as subscription_total,
                count(*)::int as subscription_payment_count
         from subscription_payments
         ${subWhere}`
      );
      const sub = (subRes.rows[0] as any) || {};

      return {
        range,
        donations: {
          gross_total: gross,
          donation_count: Number(don.donation_count || 0),
          platform_fee_total: Math.round(platformFee * 100) / 100,
          education_total: education,
          education_partner_total: Number(don.education_partner_total || 0),
          education_general_total: Number(don.education_general_total || 0),
          to_orgs_before_processor: Math.round(toOrgsBeforeProcessor * 100) / 100,
        },
        subscriptions: {
          total: Number(sub.subscription_total || 0),
          payment_count: Number(sub.subscription_payment_count || 0),
        },
        ledger: {
          platform: ledger.platform ?? 0,
          org: ledger.org ?? 0,
          ecosystem: ledger.ecosystem ?? 0,
          endowment: ledger.endowment ?? 0,
        },
      };
    }
  );

  /** UTC window for GiveBlack financial summary (admin reporting). */
  function resolveGiveblackFinancialWindow(q: Record<string, string>):
    | { ok: true; preset: string; fromIso: string; toIso: string }
    | { ok: false; error: string } {
    const preset = String(q.preset || "month").toLowerCase();
    const fromRaw = String(q.from || "").trim();
    const toRaw = String(q.to || "").trim();

    if (preset === "custom") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fromRaw) || !/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) {
        return { ok: false, error: "custom preset requires from and to as YYYY-MM-DD (UTC)" };
      }
      const fromMs = Date.parse(`${fromRaw}T00:00:00.000Z`);
      const toMs = Date.parse(`${toRaw}T23:59:59.999Z`);
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
        return { ok: false, error: "Invalid from/to date range" };
      }
      if (toMs - fromMs > 366 * 86400000) {
        return { ok: false, error: "Custom range cannot exceed 366 days" };
      }
      return { ok: true, preset: "custom", fromIso: new Date(fromMs).toISOString(), toIso: new Date(toMs).toISOString() };
    }

    if (!["day", "week", "month", "year"].includes(preset)) {
      return { ok: false, error: "preset must be day, week, month, year, or custom" };
    }

    const to = new Date();
    let from = new Date();
    if (preset === "day") {
      from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate(), 0, 0, 0, 0));
    } else if (preset === "week") {
      from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (preset === "month") {
      from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1, 0, 0, 0, 0));
    } else {
      from = new Date(Date.UTC(to.getUTCFullYear(), 0, 1, 0, 0, 0, 0));
    }
    return { ok: true, preset, fromIso: from.toISOString(), toIso: to.toISOString() };
  }

  app.get(
    "/api/admin/giveblack-financial-summary",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const q = request.query as Record<string, string>;
      const win = resolveGiveblackFinancialWindow(q);
      if (!win.ok) return reply.code(400).send({ error: win.error });

      const params = [win.fromIso, win.toIso];

      const donRes = await db.query(
        `select
           count(*)::int as donation_count,
           coalesce(sum(d.amount), 0)::numeric as donations_gross,
           coalesce(sum(round((d.amount::numeric * 0.03) * 100) / 100), 0)::numeric as giveblack_platform_fee,
           coalesce(sum(round((d.amount::numeric * 0.029 + 0.30) * 100) / 100), 0)::numeric as stripe_fee_estimate,
           coalesce(sum(d.reinvest_amount), 0)::numeric as education_reinvest,
           coalesce(sum(coalesce(d.net_amount_cents, 0)::numeric / 100), 0)::numeric as net_to_org_payout_usd
         from donations d
         where d.status = 'succeeded'
           and d.created_at >= $1::timestamptz
           and d.created_at <= $2::timestamptz`,
        params
      );
      const don = (donRes.rows[0] as Record<string, unknown>) || {};

      let subGross = 0;
      let subCount = 0;
      let subStripeEst = 0;
      try {
        const subRes = await db.query(
          `select
             coalesce(sum(sp.amount), 0)::numeric as gross,
             count(*)::int as cnt,
             coalesce(sum(round((sp.amount::numeric * 0.029 + 0.30) * 100) / 100), 0)::numeric as stripe_fee_estimate
           from subscription_payments sp
           where coalesce(sp.paid_at, sp.created_at) >= $1::timestamptz
             and coalesce(sp.paid_at, sp.created_at) <= $2::timestamptz`,
          params
        );
        const sr = subRes.rows[0] as Record<string, unknown> | undefined;
        subGross = Number(sr?.gross ?? 0);
        subCount = Number(sr?.cnt ?? 0);
        subStripeEst = Number(sr?.stripe_fee_estimate ?? 0);
      } catch (e: unknown) {
        const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code?: string }).code) : "";
        if (code !== "42P01") throw e;
      }

      const ledgerRes = await db.query(
        `with ${LEDGER_CTE} select account_type, coalesce(sum(amount), 0)::numeric as total
         from ledger
         where created_at >= $1::timestamptz and created_at <= $2::timestamptz
         group by account_type`,
        params
      );
      const ledger: Record<string, number> = {};
      for (const row of ledgerRes.rows as Array<{ account_type?: string; total?: unknown }>) {
        const k = String(row.account_type || "").trim();
        ledger[k] = Number(row.total || 0);
      }

      const donationsGross = Number(don.donations_gross || 0);
      const donationStripeEst = Number(don.stripe_fee_estimate || 0);
      const giveblackPlatform = Number(don.giveblack_platform_fee || 0);
      const education = Number(don.education_reinvest || 0);
      const netToOrg = Number(don.net_to_org_payout_usd || 0);

      const totalCollected = Math.round((donationsGross + subGross) * 100) / 100;
      const stripeFeeEstimateTotal = Math.round((donationStripeEst + subStripeEst) * 100) / 100;
      const giveblackSubscriptionRevenue = Math.round((subGross - subStripeEst) * 100) / 100;

      return {
        preset: win.preset,
        from: win.fromIso,
        to: win.toIso,
        notes: {
          stripe_fee:
            "Estimated US card pricing (2.9% + $0.30 per successful donation and per subscription invoice). Actual Stripe fees vary by card and pricing.",
          giveblack_platform_fee: "GiveBlack application fee modeled as 3% of succeeded donation gross (subscriptions excluded).",
          net_to_org_payout_usd: "Sum of net_amount_cents/100 for succeeded donations in range (org payout basis when set).",
        },
        donations: {
          count: Number(don.donation_count || 0),
          gross_total: donationsGross,
          giveblack_platform_fee: giveblackPlatform,
          stripe_fee_estimate: donationStripeEst,
          education_reinvest: education,
          net_to_org_payout_usd: netToOrg,
        },
        subscriptions: {
          payment_count: subCount,
          gross_total: subGross,
          stripe_fee_estimate: subStripeEst,
          giveblack_revenue_after_stripe_estimate: giveblackSubscriptionRevenue,
        },
        combined: {
          total_collected: totalCollected,
          giveblack_platform_fee_donations: giveblackPlatform,
          stripe_fee_estimate_total: stripeFeeEstimateTotal,
          education_reinvest_total: education,
        },
        ledger: {
          platform: ledger.platform ?? 0,
          org: ledger.org ?? 0,
          ecosystem: ledger.ecosystem ?? 0,
          endowment: ledger.endowment ?? 0,
        },
      };
    }
  );

  /** The organization's Stripe subscription that can still bill it, if any. */
  async function liveStripeSubscription(orgId: string): Promise<{ id: string; itemId: string; status: string } | null> {
    if (!env.STRIPE_SECRET_KEY) return null;
    const res = await db.query(
      `select stripe_subscription_id as id from org_subscriptions
       where org_id = $1 and stripe_subscription_id is not null order by updated_at desc limit 5`,
      [orgId]
    );
    for (const row of res.rows as Array<{ id: string }>) {
      try {
        const sub = await getStripe().subscriptions.retrieve(row.id);
        if (LIVE_SUBSCRIPTION_STATUSES.has(sub.status)) {
          return { id: sub.id, itemId: sub.items.data[0]?.id ?? "", status: sub.status };
        }
      } catch (err) {
        if ((err as { code?: string }).code !== "resource_missing") throw err;
      }
    }
    return null;
  }

  /** Gives an organization a plan. A billed subscription is changed in Stripe; otherwise it is complimentary. */
  async function grantPlan(orgId: string, tier: string): Promise<void> {
    const live = await liveStripeSubscription(orgId);
    if (live) {
      const updated = await getStripe().subscriptions.update(live.id, {
        items: [{ id: live.itemId, price: adminPriceIdForTier(tier) }],
        metadata: { tier, org_id: orgId },
        proration_behavior: "create_prorations",
        expand: SUBSCRIPTION_EXPAND,
      });
      await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, orgId);
      return;
    }
    const upd = await db.query(
      `update org_subscriptions set tier = $2, status = 'active', cancel_at_period_end = false, canceled_at = null,
              current_period_start = null, current_period_end = null, updated_at = now()
       where id = (select id from org_subscriptions where org_id = $1 and stripe_subscription_id is null
                   order by created_at desc limit 1)`,
      [orgId, tier]
    );
    if (!upd.rowCount) {
      await db.query(
        `insert into org_subscriptions (id, org_id, tier, status, created_at, updated_at)
         values ($1, $2, $3, 'active', now(), now())`,
        [randomUUID(), orgId, tier]
      );
    }
  }

  /** Ends a plan now. Billing in Stripe stops first, so nobody keeps paying for a removed plan. */
  async function removePlan(orgId: string): Promise<void> {
    const live = await liveStripeSubscription(orgId);
    if (live) {
      const canceled = await getStripe().subscriptions.cancel(live.id);
      await upsertOrgSubscriptionFromStripe(canceled as unknown as Record<string, unknown>, orgId);
    }
    await db.query(
      `update org_subscriptions set tier = 'free', status = 'canceled', cancel_at_period_end = false,
              canceled_at = coalesce(canceled_at, now()), updated_at = now()
       where org_id = $1 and status <> 'canceled'`,
      [orgId]
    );
  }

  // Manual subscription controls for the admin panel.
  app.post(
    "/api/admin/subscriptions/:id/add",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { tier?: string };
      const tier = String(body.tier || "").toLowerCase();

      if (!ADMIN_SUBSCRIPTION_TIERS.has(tier)) {
        return reply.code(400).send({ error: "tier must be growth or institutional" });
      }

      const subRes = await db.query(`select * from org_subscriptions where id = $1 limit 1`, [id]);
      const sub = subRes.rows[0] as Record<string, unknown> | undefined;
      if (!sub) return reply.code(404).send({ error: "Subscription not found" });

      try {
        await grantPlan(String(sub.org_id), tier);
      } catch (error) {
        return reply.code(400).send({ error: normalizeStripeAdminError(error, "Stripe could not update this plan") });
      }

      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/:id/remove",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const subRes = await db.query(`select * from org_subscriptions where id = $1 limit 1`, [id]);
      const sub = subRes.rows[0] as Record<string, unknown> | undefined;
      if (!sub) return reply.code(404).send({ error: "Subscription not found" });

      try {
        await removePlan(String(sub.org_id));
      } catch (error) {
        return reply.code(400).send({ error: normalizeStripeAdminError(error, "Stripe could not update this plan") });
      }

      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/org/:orgId/add",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { orgId } = request.params as { orgId: string };
      const body = (request.body ?? {}) as { tier?: string };
      const tier = String(body.tier || "").toLowerCase();
      if (!ADMIN_SUBSCRIPTION_TIERS.has(tier)) {
        return reply.code(400).send({ error: "tier must be growth or institutional" });
      }

      const orgRes = await db.query(`select id from organizations where id = $1 limit 1`, [orgId]);
      if (!orgRes.rowCount) return reply.code(404).send({ error: "Organization not found" });

      try {
        await grantPlan(orgId, tier);
      } catch (error) {
        return reply.code(400).send({ error: normalizeStripeAdminError(error, "Stripe could not update this plan") });
      }
      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/org/:orgId/remove",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { orgId } = request.params as { orgId: string };
      const orgRes = await db.query(`select id from organizations where id = $1 limit 1`, [orgId]);
      if (!orgRes.rowCount) return reply.code(404).send({ error: "Organization not found" });

      try {
        await removePlan(orgId);
      } catch (error) {
        return reply.code(400).send({ error: normalizeStripeAdminError(error, "Stripe could not update this plan") });
      }
      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/:id/cancel",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { immediate?: boolean };
      const subRes = await db.query(`select * from org_subscriptions where id = $1 limit 1`, [id]);
      const sub = subRes.rows[0] as Record<string, unknown> | undefined;
      if (!sub) return reply.code(404).send({ error: "Subscription not found" });

      const stripeSubId = String(sub.stripe_subscription_id || "");
      const immediate = Boolean(body.immediate);
      if (stripeSubId && env.STRIPE_SECRET_KEY) {
        const stripe = getStripe();
        const updated = immediate
          ? await stripe.subscriptions.cancel(stripeSubId)
          : await stripe.subscriptions.update(stripeSubId, { cancel_at_period_end: true });
        const saved = await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, String(sub.org_id || ""));
        return { success: true, subscription: saved };
      }

      await db.query(
        `update org_subscriptions
         set status = $2,
             cancel_at_period_end = $3,
             canceled_at = case when $2 = 'canceled' then now() else canceled_at end,
             updated_at = now()
         where id = $1`,
        [id, immediate ? "canceled" : String(sub.status || "active"), !immediate]
      );
      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/:id/resume",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const subRes = await db.query(`select * from org_subscriptions where id = $1 limit 1`, [id]);
      const sub = subRes.rows[0] as Record<string, unknown> | undefined;
      if (!sub) return reply.code(404).send({ error: "Subscription not found" });

      const stripeSubId = String(sub.stripe_subscription_id || "");
      if (stripeSubId && env.STRIPE_SECRET_KEY) {
        try {
          const stripe = getStripe();
          const updated = await stripe.subscriptions.update(stripeSubId, { cancel_at_period_end: false });
          const saved = await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, String(sub.org_id || ""));
          return { success: true, subscription: saved };
        } catch (error) {
          const friendly = normalizeStripeAdminError(error, "Failed to resume subscription");
          return reply.code(400).send({ error: friendly });
        }
      }

      await db.query(
        `update org_subscriptions set cancel_at_period_end = false, canceled_at = null, updated_at = now() where id = $1`,
        [id]
      );
      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/:id/change-tier",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { tier?: string };
      const tier = String(body.tier || "").toLowerCase();
      if (!ADMIN_SUBSCRIPTION_TIERS.has(tier)) {
        return reply.code(400).send({ error: "tier must be growth or institutional" });
      }

      const subRes = await db.query(`select * from org_subscriptions where id = $1 limit 1`, [id]);
      const sub = subRes.rows[0] as Record<string, unknown> | undefined;
      if (!sub) return reply.code(404).send({ error: "Subscription not found" });

      const stripeSubId = String(sub.stripe_subscription_id || "");
      if (stripeSubId && env.STRIPE_SECRET_KEY) {
        try {
          const stripe = getStripe();
          const current = await stripe.subscriptions.retrieve(stripeSubId);
          const itemId = current.items.data[0]?.id;
          if (!itemId) return reply.code(400).send({ error: "Subscription item not found in Stripe" });
          const updated = await stripe.subscriptions.update(stripeSubId, {
            items: [{ id: itemId, price: adminPriceIdForTier(tier) }],
            metadata: { ...(current.metadata || {}), tier, org_id: String(sub.org_id || "") },
            proration_behavior: "create_prorations"
          });
          const saved = await upsertOrgSubscriptionFromStripe(updated as unknown as Record<string, unknown>, String(sub.org_id || ""));
          return { success: true, subscription: saved };
        } catch (error) {
          const friendly = normalizeStripeAdminError(error, "Failed to change subscription tier");
          return reply.code(400).send({ error: friendly });
        }
      }

      await db.query(`update org_subscriptions set tier = $2, updated_at = now() where id = $1`, [id, tier]);
      return { success: true };
    }
  );

  app.post(
    "/api/admin/subscriptions/:id/ban",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManagePayments")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { cancel_now?: boolean };
      const subRes = await db.query(`select * from org_subscriptions where id = $1 limit 1`, [id]);
      const sub = subRes.rows[0] as Record<string, unknown> | undefined;
      if (!sub) return reply.code(404).send({ error: "Subscription not found" });

      const orgId = String(sub.org_id || "");
      const cancelNow = body.cancel_now !== false;
      let subscription: unknown = null;

      const stripeSubId = String(sub.stripe_subscription_id || "");
      if (cancelNow && stripeSubId && env.STRIPE_SECRET_KEY) {
        const stripe = getStripe();
        const canceled = await stripe.subscriptions.cancel(stripeSubId);
        subscription = await upsertOrgSubscriptionFromStripe(canceled as unknown as Record<string, unknown>, orgId);
      } else if (cancelNow) {
        await db.query(
          `update org_subscriptions set status = 'canceled', cancel_at_period_end = false, canceled_at = now(), updated_at = now() where id = $1`,
          [id]
        );
      }

      await db.query(`update organizations set archived_at = now(), updated_at = now() where id = $1`, [orgId]);
      const orgRes = await db.query(`select contact_email from organizations where id = $1 limit 1`, [orgId]);
      const orgEmail = String((orgRes.rows[0] as Record<string, unknown> | undefined)?.contact_email || "").trim().toLowerCase();
      if (orgEmail) {
        await db.query(`update users set disabled_at = now(), updated_at = now() where lower(trim(email)) = $1`, [orgEmail]);
      }
      await db.query(
        `update users
         set disabled_at = now(), updated_at = now()
         where id in (
           select cr.user_id
           from charity_requests cr
           where cr.status = 'approved'
             and lower(trim(coalesce(cr.contact_email, ''))) = $1
         )`,
        [orgEmail]
      );
      await db.query(
        `update user_sessions
         set revoked_at = now()
         where revoked_at is null
           and user_id in (
             select u.id
             from users u
             where u.disabled_at is not null
               and lower(trim(u.email)) = $1
           )`,
        [orgEmail]
      );

      return { success: true, subscription };
    }
  );

  app.get(
    "/api/admin/community-campaigns",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager")] },
    async (request) => {
      const q = request.query as Record<string, string>;
      const page = Math.max(1, parseInt(q.page || "1", 10));
      const limit = Math.min(100, Math.max(1, parseInt(q.limit || "50", 10)));
      const offset = (page - 1) * limit;
      const values: unknown[] = [];
      const where: string[] = [];
      if (q.status) { values.push(q.status); where.push(`cc.status = $${values.length}`); }
      if (q.verification_status) { values.push(q.verification_status); where.push(`cc.verification_status = $${values.length}`); }
      if (q.category_id) { values.push(q.category_id); where.push(`cc.category_id = $${values.length}`); }
      if (q.search) { values.push(`%${q.search}%`); where.push(`(cc.title ilike $${values.length} or cc.description ilike $${values.length})`); }
      const w = where.length ? `where ${where.join(" and ")}` : "";
      const countRes = await db.query(`select count(*)::int as c from community_campaigns cc ${w}`, values);
      const total = Number(countRes.rows[0]?.c ?? 0);
      const result = await db.query(
        `select cc.*, cc.goal_amount as goal, cc.raised_amount as raised, u.full_name as creator_name, cat.name as category_name
         from community_campaigns cc
         left join users u on u.id = cc.creator_id
         left join categories cat on cat.id = cc.category_id
         ${w} order by cc.created_at desc limit $${values.length + 1} offset $${values.length + 2}`,
        [...values, limit, offset]
      );
      return { campaigns: result.rows, total, page, limit, totalPages: Math.ceil(total / limit) };
    }
  );

  app.get(
    "/api/admin/community-campaigns/:id",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const campRes = await db.query(
        `select cc.*, cc.goal_amount as goal, cc.raised_amount as raised, u.full_name as creator_name, u.email as creator_email
         from community_campaigns cc left join users u on u.id = cc.creator_id where cc.id = $1`,
        [id]
      );
      if (!campRes.rowCount) return reply.code(404).send({ error: "Not found" });
      const updates = await db.query(`select * from community_campaign_updates where campaign_id = $1 order by created_at desc`, [id]);
      const donations = await db.query(`select d.*, u.full_name as donor_name from community_campaign_donations d left join users u on u.id = d.user_id where d.campaign_id = $1 order by d.created_at desc`, [id]);
      const reports = await db.query(`select r.*, u.full_name as reporter_name from community_campaign_reports r left join users u on u.id = r.reporter_id where r.campaign_id = $1 order by r.created_at desc`, [id]);
      const camp = campRes.rows[0] as Record<string, unknown>;
      return {
        campaign: camp,
        updates: updates.rows,
        donations: donations.rows,
        reports: reports.rows,
        creator: { name: camp.creator_name, email: camp.creator_email }
      };
    }
  );

  app.put(
    "/api/admin/community-campaigns/:id/verify",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { verified?: boolean; verification_status?: string };
      const allowed = ["pending", "verified", "flagged"];
      let status = "pending";
      if (body.verification_status && allowed.includes(body.verification_status)) {
        status = body.verification_status;
      } else if (body.verified !== undefined) {
        status = body.verified ? "verified" : "pending";
      }
      await db.query(
        `update community_campaigns set verification_status = $2 where id = $1`,
        [id, status]
      );
      return { success: true };
    }
  );

  app.put(
    "/api/admin/community-campaigns/:id/status",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { status: string };
      await db.query(`update community_campaigns set status = $2 where id = $1`, [id, body.status]);
      return { success: true };
    }
  );

  app.put(
    "/api/admin/community-campaign-reports/:id",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { status?: string; admin_notes?: string };
      const sets: string[] = [];
      const values: unknown[] = [];
      if (body.status !== undefined) { values.push(body.status); sets.push(`status = $${values.length}`); }
      if (body.admin_notes !== undefined) { values.push(body.admin_notes); sets.push(`admin_notes = $${values.length}`); }
      if (sets.length) {
        values.push(id);
        await db.query(`update community_campaign_reports set ${sets.join(", ")} where id = $${values.length}`, values);
      }
      return { success: true };
    }
  );

  app.get(
    "/api/admin/categories",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async () => {
      const result = await db.query(
        `select c.id, c.name, c.icon, c.color, c.image_url,
                c.icon_bg_color, c.icon_border_color,
                coalesce(oc.cnt, 0)::int as count
         from categories c
         left join (
           select category_id, count(*)::int as cnt
           from organizations
           where archived_at is null and category_id is not null
           group by category_id
         ) oc on oc.category_id = c.id
         order by c.name`
      );
      return { categories: result.rows };
    }
  );

  app.post(
    "/api/admin/categories",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const body = (request.body ?? {}) as {
        name: string;
        icon?: string;
        color?: string;
        image_url?: string | null;
        icon_bg_color?: string | null;
        icon_border_color?: string | null;
      };
      const id = `cat-${body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "")}`;
      await db.query(
        `insert into categories (id, name, icon, color, image_url, icon_bg_color, icon_border_color) values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          body.name,
          body.icon || null,
          body.color || null,
          body.image_url || null,
          body.icon_bg_color ?? null,
          body.icon_border_color ?? null,
        ]
      );
      return { success: true, id };
    }
  );

  app.put(
    "/api/admin/categories/:id",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as {
        name?: string;
        icon?: string;
        color?: string;
        image_url?: string | null;
        icon_bg_color?: string | null;
        icon_border_color?: string | null;
      };
      const sets: string[] = [];
      const values: unknown[] = [];
      if (body.name !== undefined) { values.push(body.name); sets.push(`name = $${values.length}`); }
      if (body.icon !== undefined) { values.push(body.icon); sets.push(`icon = $${values.length}`); }
      if (body.color !== undefined) { values.push(body.color); sets.push(`color = $${values.length}`); }
      if (body.image_url !== undefined) { values.push(body.image_url); sets.push(`image_url = $${values.length}`); }
      if (body.icon_bg_color !== undefined) { values.push(body.icon_bg_color); sets.push(`icon_bg_color = $${values.length}`); }
      if (body.icon_border_color !== undefined) { values.push(body.icon_border_color); sets.push(`icon_border_color = $${values.length}`); }
      if (sets.length) {
        let oldImage: string | null = null;
        if (body.image_url !== undefined) {
          const prev = await db.query<{ image_url: string | null }>(
            "select image_url from categories where id = $1",
            [id]
          );
          oldImage = prev.rows[0]?.image_url ?? null;
        }
        values.push(id);
        await db.query(`update categories set ${sets.join(", ")} where id = $${values.length}`, values);
        if (oldImage && oldImage !== (body.image_url ?? null)) scheduleR2Delete(oldImage);
      }
      return { success: true };
    }
  );

  app.delete(
    "/api/admin/categories/:id",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request) => {
      const { id } = request.params as { id: string };
      const prev = await db.query<{ image_url: string | null }>(
        "select image_url from categories where id = $1",
        [id]
      );
      const oldImage = prev.rows[0]?.image_url ?? null;
      // Keep the UI promise: organizations using this category become uncategorized.
      // Without this, Postgres rejects the delete due to the FK constraint.
      await db.query(`update organizations set category_id = null where category_id = $1`, [id]);
      await db.query(`delete from categories where id = $1`, [id]);
      if (oldImage) scheduleR2Delete(oldImage);
      return { success: true };
    }
  );

  app.post(
    "/api/admin/staff",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManageUsers")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { email: string; name: string; role: string; permissions?: unknown };
      if (!body.email || !body.name) return reply.code(400).send({ error: "email and name are required" });
      if (!["admin", "manager", "staff"].includes(body.role || "")) {
        return reply.code(400).send({ error: "role must be admin, manager, or staff" });
      }
      const email = body.email.toLowerCase().trim();
      const staffRoles = ["admin", "super_admin", "manager", "staff"];
      const existing = await db.query<{ id: string; role: string }>(
        "select id, role from users where lower(email) = $1 limit 1",
        [email]
      );
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (staffRoles.includes(row.role)) {
          return reply.code(409).send({ error: "This user is already a staff member" });
        }
        if (row.role === "charity_owner") {
          return reply.code(409).send({
            error:
              "This email is a charity account. Add a different email for staff, or change the account role outside the staff form.",
          });
        }
        await db.query(
          `update users set full_name = $1, role = $2, admin_permissions = $3::jsonb, updated_at = now() where id = $4`,
          [body.name, body.role, JSON.stringify(body.permissions ?? null), row.id]
        );
        return { success: true };
      }
      try {
        await db.query(
          `insert into users (email, full_name, password_hash, role, admin_permissions) values ($1, $2, null, $3, $4::jsonb)`,
          [email, body.name, body.role, JSON.stringify(body.permissions ?? null)]
        );
        return { success: true };
      } catch (e: unknown) {
        const pgErr = e as { code?: string };
        if (pgErr.code === "23505") return reply.code(409).send({ error: "Email already exists" });
        return reply.code(500).send({ error: "Failed to create account" });
      }
    }
  );

  app.put(
    "/api/admin/staff",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManageUsers")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { targetEmail: string; name?: string; email?: string; role?: string; permissions?: unknown };
      if (!body.targetEmail) return reply.code(400).send({ error: "targetEmail is required" });
      const sets: string[] = [];
      const values: unknown[] = [];
      if (body.name) { values.push(body.name); sets.push(`full_name = $${values.length}`); }
      if (body.email) { values.push(body.email.toLowerCase()); sets.push(`email = $${values.length}`); }
      if (body.role && ["admin", "manager", "staff"].includes(body.role)) { values.push(body.role); sets.push(`role = $${values.length}`); }
      if (body.permissions !== undefined) { values.push(JSON.stringify(body.permissions ?? null)); sets.push(`admin_permissions = $${values.length}::jsonb`); }
      if (!sets.length) return { success: true };
      values.push(body.targetEmail.toLowerCase());
      sets.push(`updated_at = now()`);
      await db.query(`update users set ${sets.join(", ")} where email = $${values.length}`, values);
      return { success: true };
    }
  );

  app.delete(
    "/api/admin/staff",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManageUsers")] },
    async (request, reply) => {
      const email = (request.query as Record<string, string>)?.email;
      if (!email) return reply.code(400).send({ error: "email query parameter required" });
      const emailNorm = email.toLowerCase().trim();
      const currentUser = request.user as { sub: string; email: string };
      if (emailNorm === currentUser.email?.toLowerCase()) {
        return reply.code(400).send({ error: "Cannot delete your own account" });
      }
      const u = await db.query<{ id: string; role: string; password_hash: string | null }>(
        "select id, role, password_hash from users where lower(email) = $1 limit 1",
        [emailNorm]
      );
      if (!u.rowCount) return reply.code(404).send({ error: "User not found" });
      const row = u.rows[0];
      const removableRoles = ["admin", "manager", "staff"];
      if (!removableRoles.includes(row.role)) {
        if (row.role === "super_admin") {
          return reply.code(400).send({ error: "Cannot remove a super admin from this screen" });
        }
        return reply.code(400).send({ error: "Not a staff account" });
      }
      const oauth = await db.query("select 1 from oauth_identities where user_id = $1 limit 1", [row.id]);
      const don = await db.query("select count(*)::int as c from donations where user_id = $1", [row.id]);
      const donationCount = Number((don.rows[0] as { c?: number } | undefined)?.c ?? 0);
      const hasRealAccount = Boolean(row.password_hash) || Boolean(oauth.rowCount) || donationCount > 0;
      if (hasRealAccount) {
        await db.query(
          `update users set role = 'donor', admin_permissions = null, updated_at = now() where id = $1`,
          [row.id]
        );
      } else {
        await db.query(`delete from users where id = $1`, [row.id]);
      }
      return { success: true };
    }
  );

  // ── Admin deletes (dangerous; block when donations exist) ─────────────────

  app.delete(
    "/api/admin/users/:id",
    { preHandler: [app.authenticate, app.requireAdminPermission("canManageUsers")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const currentUser = request.user as { sub?: string };
      if (!id) return reply.code(400).send({ error: "id required" });
      if (currentUser?.sub && String(currentUser.sub) === String(id)) {
        return reply.code(400).send({ error: "Cannot delete your own account" });
      }
      await db.query("delete from users where id = $1", [id]);
      return { success: true };
    }
  );

  app.delete(
    "/api/admin/campaigns/:id",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const force = String((request.query as Record<string, unknown>)?.force ?? "").toLowerCase() === "true" ||
        String((request.query as Record<string, unknown>)?.force ?? "") === "1";
      if (!id) return reply.code(400).send({ error: "id required" });
      const donations = await db.query("select count(*)::int as c from donations where campaign_id = $1", [id]);
      const c = Number((donations.rows[0] as { c?: number } | undefined)?.c ?? 0);
      if (!force && c > 0) {
        return reply
          .code(409)
          .send({ error: "Cannot permanently delete a campaign with donations. Archive/pause it instead." });
      }
      await db.query("delete from campaigns where id = $1", [id]);
      return { success: true };
    }
  );

  app.delete(
    "/api/admin/organizations/:id",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const force = String((request.query as Record<string, unknown>)?.force ?? "").toLowerCase() === "true" ||
        String((request.query as Record<string, unknown>)?.force ?? "") === "1";
      if (!id) return reply.code(400).send({ error: "id required" });
      const donations = await db.query(
        `select count(*)::int as c
         from donations d
         left join campaigns c on c.id = d.campaign_id
         where d.org_id = $1 or c.organization_id = $1`,
        [id]
      );
      const c = Number((donations.rows[0] as { c?: number } | undefined)?.c ?? 0);
      if (!force && c > 0) {
        return reply
          .code(409)
          .send({ error: "Cannot permanently delete an organization with donations. Archive it instead." });
      }
      await db.query("delete from organizations where id = $1", [id]);
      return { success: true };
    }
  );

  app.get(
    "/api/admin/donations",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager", "staff")] },
    async (request) => {
      const q = request.query as Record<string, string>;
      const page = Math.max(1, parseInt(q.page || "1", 10));
      const limit = Math.min(200, Math.max(1, parseInt(q.limit || "100", 10)));
      const offset = (page - 1) * limit;
      const values: unknown[] = [];
      const where: string[] = [];
      if (q.status) { values.push(q.status); where.push(`d.status = $${values.length}`); }
      if (q.search) {
        values.push(`%${q.search}%`);
        where.push(`(u.full_name ilike $${values.length} or d.user_email ilike $${values.length} or d.donor_email ilike $${values.length} or u.email ilike $${values.length} or o.name ilike $${values.length})`);
      }
      if (q.date_from) { values.push(q.date_from); where.push(`d.created_at >= $${values.length}::timestamptz`); }
      if (q.date_to) { values.push(q.date_to + "T23:59:59Z"); where.push(`d.created_at <= $${values.length}::timestamptz`); }
      const w = where.length ? `where ${where.join(" and ")}` : "";
      const countRes = await db.query(
        `select count(*)::int as c
         from donations d
         left join users u on u.id = d.user_id
         left join campaigns c on c.id = d.campaign_id
         left join organizations o on o.id = coalesce(d.org_id, c.organization_id)
         ${w}`,
        values
      );
      const total = Number(countRes.rows[0]?.c ?? 0);
      const result = await db.query(
        `select d.*,
                case when d.is_anonymous then 'Anonymous Donor'
                     else coalesce(d.donor_name, u.full_name, 'Unknown')
                end as donor_name,
                coalesce(d.donor_email, u.email) as user_email,
                o.name as org_name,
                ep.name as education_partner_name,
                fo.name as fund_code_org_name,
                coalesce(d.platform_fee_amount, ds.platform_fee, 0) as platform_fee,
                coalesce(d.net_amount_cents / 100.0, ds.net_to_org, 0) as net_to_org
         from donations d
         left join users u on u.id = d.user_id
         left join campaigns c on c.id = d.campaign_id
         left join organizations o on o.id = coalesce(d.org_id, c.organization_id)
         left join education_partners ep on ep.id = d.education_partner_id
         left join organizations fo on fo.id = d.fund_code_org_id
         left join donation_splits ds on ds.donation_id = d.id
         ${w} order by d.created_at desc
         limit $${values.length + 1} offset $${values.length + 2}`,
        [...values, limit, offset]
      );
      return { donations: result.rows, total, page, limit, totalPages: Math.ceil(total / limit) };
    }
  );

  app.post(
    "/api/admin/donations/bulk-delete",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { ids?: string[]; force?: boolean };
      const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(String).filter(Boolean))] : [];
      if (!ids.length) return reply.code(400).send({ error: "ids required" });
      if (ids.length > 200) return reply.code(400).send({ error: "Max 200 donations per request" });
      const force = Boolean(body.force);

      const result = await withTx(async (client) => {
        const existing = await client.query<{ id: string; status: string; campaign_id: string | null; user_id: string | null }>(
          `select id, status, campaign_id, user_id from donations where id = any($1::uuid[])`,
          [ids]
        );
        const foundIds = new Set(existing.rows.map((r) => r.id));
        const notFound = ids.filter((id) => !foundIds.has(id));

        const skipped: Array<{ id: string; reason: string }> = [];
        const deletableIds: string[] = [];
        for (const row of existing.rows) {
          if (!force && row.status !== "pending" && row.status !== "failed") {
            skipped.push({ id: row.id, reason: `Cannot delete ${row.status} donation without force` });
          } else {
            deletableIds.push(row.id);
          }
        }

        let deletedRows: Array<{ id: string; campaign_id: string | null; user_id: string | null; status: string }> = [];
        if (deletableIds.length) {
          const del = await client.query<{ id: string; campaign_id: string | null; user_id: string | null; status: string }>(
            `delete from donations where id = any($1::uuid[]) returning id, campaign_id, user_id, status`,
            [deletableIds]
          );
          deletedRows = del.rows;
        }

        if (deletedRows.some((r) => r.status === "succeeded")) {
          await syncOrganizationRaisedFromSucceededDonations(client);

          const campaignIds = [...new Set(deletedRows.map((r) => r.campaign_id).filter(Boolean))] as string[];
          if (campaignIds.length) {
            await client.query(
              `update campaigns c
               set raised = coalesce(agg.raised, 0),
                   donor_count = coalesce(agg.cnt, 0),
                   updated_at = now()
               from (
                 select d.campaign_id,
                        sum(d.amount)::numeric as raised,
                        count(*)::int as cnt
                 from donations d
                 where d.status = 'succeeded'
                   and d.campaign_id = any($1::text[])
                 group by d.campaign_id
               ) agg
               where c.id = agg.campaign_id`,
              [campaignIds]
            );
            await client.query(
              `update campaigns c
               set raised = 0, donor_count = 0, updated_at = now()
               where c.id = any($1::text[])
                 and not exists (
                   select 1 from donations d
                   where d.campaign_id = c.id and d.status = 'succeeded'
                 )`,
              [campaignIds]
            );
          }

          const userIds = [...new Set(deletedRows.filter((r) => r.user_id).map((r) => r.user_id!))];
          if (userIds.length) {
            await client.query(
              `delete from donor_stats ds
               where ds.user_id = any($1::uuid[])
                 and not exists (
                   select 1 from donations d
                   where d.user_id = ds.user_id and d.status = 'succeeded'
                 )`,
              [userIds]
            );
            await client.query(
              `insert into donor_stats (user_id, total_amount_cents, donation_count, first_donation_at, last_donation_at)
               select d.user_id,
                      coalesce(sum(floor(d.amount * 100)), 0)::bigint,
                      count(*)::int,
                      min(d.created_at),
                      max(d.created_at)
               from donations d
               where d.user_id = any($1::uuid[])
                 and d.status = 'succeeded'
               group by d.user_id
               on conflict (user_id) do update set
                 total_amount_cents = excluded.total_amount_cents,
                 donation_count = excluded.donation_count,
                 first_donation_at = excluded.first_donation_at,
                 last_donation_at = excluded.last_donation_at`,
              [userIds]
            );
          }
        }

        return {
          deleted: deletedRows.length,
          deletedIds: deletedRows.map((r) => r.id),
          skipped,
          notFound,
        };
      });

      return { success: true, ...result };
    }
  );

  app.post(
    "/api/admin/charity-requests/approve",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { id: string; admin_notes?: string };
      if (!body.id) return reply.code(400).send({ error: "id is required" });
      const reqRes = await db.query("select * from charity_requests where id = $1", [body.id]);
      if (!reqRes.rowCount) return reply.code(404).send({ error: "Request not found" });
      const req = reqRes.rows[0] as Record<string, unknown>;
      if (req.status !== "pending") return reply.code(400).send({ error: "Request is not pending" });
      const orgId = String(req.charity_name || "org")
        .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "")
        + "-" + Date.now().toString(36);

      let categoryId: string | null = null;
      const catName = String(req.category || "").trim();
      if (catName) {
        const catRes = await db.query("select id from categories where lower(name) = lower($1) limit 1", [catName]);
        categoryId = (catRes.rows[0] as { id?: string } | undefined)?.id ?? null;
      }

      await db.query("BEGIN");
      try {
        await db.query(
          `insert into organizations (id, name, description, contact_email, bank_name, account_holder_name, account_last4, routing_number, image_url, cover_image_url, website, category_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            orgId,
            req.charity_name || "New Organization",
            req.description || "",
            req.contact_email || null,
            req.bank_name || null,
            req.account_holder_name || null,
            req.account_last4 || null,
            req.routing_number || null,
            req.logo_url || null,
            req.cover_image_url || null,
            req.website || null,
            categoryId,
          ]
        );
        await db.query(
          `update charity_requests set status = 'approved', admin_notes = $2, reviewed_at = now() where id = $1`,
          [body.id, body.admin_notes || null]
        );

        const draftTitle = String(req.draft_campaign_title || "").trim();
        if (draftTitle) {
          const campId = `camp-${Date.now()}`;
          const goal = Number(req.draft_campaign_goal) || 0;
          await db.query(
            `insert into campaigns (id, title, description, story, about, goal, raised, status, organization_id, location, main_image_url, created_at)
             values ($1, $2, $3, $4, $5, $6, 0, 'pending_review', $7, $8, $9, now())`,
            [
              campId,
              draftTitle.slice(0, 200),
              String(req.draft_campaign_description || "").trim() || null,
              String(req.draft_campaign_story || "").trim() || null,
              String(req.draft_campaign_about || "").trim() || null,
              goal,
              orgId,
              String(req.draft_campaign_location || "").trim() || null,
              String(req.draft_campaign_image_url || "").trim() || null,
            ]
          );
          let galleryUrls: string[] = [];
          const rawGallery = req.draft_campaign_gallery_urls;
          if (Array.isArray(rawGallery)) {
            galleryUrls = rawGallery.map((u) => String(u).trim()).filter(Boolean).slice(0, 5);
          } else if (typeof rawGallery === "string") {
            try {
              const parsed = JSON.parse(rawGallery) as unknown;
              if (Array.isArray(parsed)) galleryUrls = parsed.map((u) => String(u).trim()).filter(Boolean).slice(0, 5);
            } catch {
              /* ignore */
            }
          }
          if (galleryUrls.length) {
            const values: unknown[] = [];
            const chunks: string[] = [];
            let order = 0;
            for (const imageUrl of galleryUrls) {
              const imgId = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
              values.push(imgId, campId, orgId, imageUrl, null, order++);
              const o = (values.length / 6 - 1) * 6;
              chunks.push(`($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6})`);
            }
            await db.query(
              `insert into campaign_images (id, campaign_id, org_id, image_url, caption, sort_order) values ${chunks.join(", ")}`,
              values
            );
          }
        }

        await db.query("COMMIT");

        const contactEmail = req.contact_email as string | null;
        const charityName = req.charity_name as string || "your organization";
        if (contactEmail) {
          try {
            const { sendEmail } = await import("../services/email.js");
            const { buildCharityApprovedEmail } = await import("../lib/org-invitation-email.js");
            const { subject, html } = buildCharityApprovedEmail({ charityName });
            const bccList = await getAdminBccEmails();
            await sendEmail({
              to: contactEmail,
              subject,
              bcc: bccList.length ? bccList : undefined,
              html,
              tags: ["giveblack", "charity-approved"],
            });
          } catch (emailErr) {
            app.log.error({ err: emailErr, email: contactEmail }, "Failed to send approval email");
          }
        }

        const applicantUserId = req.user_id as string | null | undefined;
        if (applicantUserId) {
          const { notifyCharityApplicationApproved } = await import("../services/user-push.js");
          void notifyCharityApplicationApproved(String(applicantUserId), charityName, orgId).catch((err) =>
            app.log.error({ err }, "notifyCharityApplicationApproved")
          );
        }

        return { success: true, org_id: orgId };
      } catch (e) {
        await db.query("ROLLBACK");
        throw e;
      }
    }
  );

  app.post(
    "/api/admin/charity-requests/reject",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { id: string; rejection_reason?: string };
      if (!body.id) return reply.code(400).send({ error: "id is required" });

      const reqRes = await db.query("select charity_name, contact_email, status from charity_requests where id = $1", [body.id]);
      const charityReq = reqRes.rows[0] as Record<string, unknown> | undefined;
      if (!charityReq) return reply.code(404).send({ error: "Request not found" });
      if (charityReq.status !== "pending") return reply.code(400).send({ error: "Request is not pending" });

      await db.query(
        `update charity_requests set status = 'rejected', rejection_reason = $2, reviewed_at = now() where id = $1`,
        [body.id, body.rejection_reason || null]
      );

      const contactEmail = charityReq?.contact_email as string | null;
      const charityName = charityReq?.charity_name as string || "your organization";
      if (contactEmail) {
        try {
          const { sendEmail } = await import("../services/email.js");
          const { emailLayout, escapeEmailHtml } = await import("../services/email-template.js");
          const supportEmail = env.SUPPORT_EMAIL || "support@giveblackapp.com";
          const content = `
            <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Application Update</h2>
            <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">We have reviewed the application for <strong>${escapeEmailHtml(charityName)}</strong>.</p>
            <div style="background:#1a1a1a;border-radius:12px;padding:20px;margin-bottom:24px;">
              <p style="color:#cccccc;margin:0 0 12px 0;">Unfortunately, we are unable to approve your application at this time.</p>
              ${body.rejection_reason ? `<p style="color:#999999;margin:12px 0 0 0;"><strong>Reason:</strong> ${escapeEmailHtml(body.rejection_reason)}</p>` : ""}
            </div>
            <p style="color:#999999;font-size:14px;">If you believe this was an error or have additional information, please contact us at <a href="mailto:${supportEmail}" style="color:#1cbf72;text-decoration:none;">${supportEmail}</a>.</p>
          `;
          const bccList = await getAdminBccEmails();
          await sendEmail({
            to: contactEmail,
            subject: "Update on Your GiveBlack Application",
            bcc: bccList.length ? bccList : undefined,
            html: emailLayout(content),
            tags: ["giveblack", "charity-rejected"],
          });
        } catch (emailErr) {
          app.log.error({ err: emailErr, email: contactEmail }, "Failed to send rejection email");
        }
      }

      return { success: true };
    }
  );

  app.get(
    "/api/admin/admin-emails",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (_request, reply) => {
      const rows = await db.query("select id, email, created_at from admin_emails order by created_at asc");
      return {
        emails: rows.rows as { id: string; email: string; created_at: string }[],
        mainAdminEmail: env.ADMIN_EMAIL || null,
      };
    }
  );

  app.post(
    "/api/admin/admin-emails",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { email?: string };
      const raw = body.email?.trim?.();
      if (!raw) return reply.code(400).send({ error: "email is required" });
      const email = raw.toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) return reply.code(400).send({ error: "Invalid email address" });
      const countRes = await db.query("select count(*)::int as c from admin_emails");
      const count = (countRes.rows[0] as { c: number })?.c ?? 0;
      if (count >= MAX_ADMIN_EMAILS) return reply.code(400).send({ error: `Maximum ${MAX_ADMIN_EMAILS} admin emails allowed. Remove one before adding another.` });
      const existing = await db.query("select 1 from admin_emails where email = $1", [email]);
      if (existing.rowCount) return reply.code(400).send({ error: "This email is already in the list" });
      await db.query("insert into admin_emails (email) values ($1)", [email]);
      const rows = await db.query("select id, email, created_at from admin_emails order by created_at asc");
      return { success: true, emails: rows.rows as { id: string; email: string; created_at: string }[] };
    }
  );

  app.delete(
    "/api/admin/admin-emails/:email",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const email = decodeURIComponent((request.params as { email: string }).email);
      if (!email?.trim()) return reply.code(400).send({ error: "email is required" });
      const result = await db.query("delete from admin_emails where email = $1 returning id", [email.trim().toLowerCase()]);
      if (!result.rowCount) return reply.code(404).send({ error: "Admin email not found" });
      const rows = await db.query("select id, email, created_at from admin_emails order by created_at asc");
      return { success: true, emails: rows.rows as { id: string; email: string; created_at: string }[] };
    }
  );

  app.post(
    "/api/admin/org-invitations/send",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as {
        email?: string;
        contactName?: string;
        organizationName?: string;
        personalMessage?: string;
      };
      const email = body.email?.trim().toLowerCase();
      if (!email) return reply.code(400).send({ error: "email is required" });
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) return reply.code(400).send({ error: "Invalid email address" });

      const emailMissing = getEmailConfigError();
      if (emailMissing) return reply.code(503).send({ error: emailMissing });

      try {
        const { buildOrgInvitationEmail, ORG_PORTAL_SIGNUP_URL } = await import("../lib/org-invitation-email.js");
        const { subject, html } = buildOrgInvitationEmail({
          contactEmail: email,
          contactName: body.contactName,
          organizationName: body.organizationName,
          personalMessage: body.personalMessage,
        });
        const bccList = await getAdminBccEmails();
        await sendEmail({
          to: email,
          subject,
          html,
          bcc: bccList.length ? bccList : undefined,
          tags: ["giveblack", "org-invitation"],
        });
        const user = request.user as { sub?: string; email?: string };
        request.log.info(
          { to: email, org: body.organizationName, sentBy: user.email || user.sub },
          "Org invitation email sent"
        );
        return {
          success: true,
          message: `Invitation sent to ${email}`,
          signupUrl: ORG_PORTAL_SIGNUP_URL,
        };
      } catch (err) {
        request.log.error({ err, email }, "Send org invitation failed");
        const message = err instanceof Error ? err.message : "Failed to send invitation";
        return reply.code(503).send({ error: message });
      }
    }
  );

  app.get(
    "/api/admin/org-invitations/info",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async () => {
      const { ORG_PORTAL_SIGNUP_URL, ORG_PORTAL_LOGIN_URL } = await import("../lib/org-invitation-email.js");
      return {
        signupUrl: ORG_PORTAL_SIGNUP_URL,
        loginUrl: ORG_PORTAL_LOGIN_URL,
      };
    }
  );

  app.post(
    "/api/admin/admin-emails/send-test",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const body = (request.body ?? {}) as { email?: string };
      const raw = body.email?.trim?.();
      if (!raw) return reply.code(400).send({ error: "email is required" });
      const email = raw.toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) return reply.code(400).send({ error: "Invalid email address" });
      try {
        const { sendEmail, getEmailConfigError } = await import("../services/email.js");
        const emailMissing = getEmailConfigError();
        if (emailMissing) return reply.code(503).send({ error: emailMissing });
        const { emailLayout } = await import("../services/email-template.js");
        const content = `
          <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Test email</h2>
          <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">This is a test from the GiveBlack admin panel. If you received this, outbound email from GiveBlack is working.</p>
          <p style="color:#999999;font-size:14px;">Sent at ${new Date().toISOString()}</p>
        `;
        await sendEmail({
          to: email,
          subject: "GiveBlack: Test email",
          html: emailLayout(content),
          tags: ["giveblack", "test-admin"],
        });
        return { success: true, message: "Test email sent successfully." };
      } catch (err) {
        app.log.error({ err, email }, "Send test admin email failed");
        const message = err instanceof Error ? err.message : "Failed to send email";
        return reply.code(503).send({ error: message });
      }
    }
  );

  app.post(
    "/api/admin/admin-emails/send-test-all",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (_request, reply) => {
      const toSend: string[] = [];
      if (env.ADMIN_EMAIL) toSend.push(env.ADMIN_EMAIL);
      if (env.ADMIN_EMAIL_2) {
        const second = env.ADMIN_EMAIL_2.trim();
        if (second && !toSend.some((e) => e.toLowerCase() === second.toLowerCase())) toSend.push(second);
      }
      const rows = await db.query("select email from admin_emails order by created_at asc");
      for (const row of rows.rows as { email: string }[]) {
        const e = row?.email?.trim?.();
        if (e && !toSend.includes(e.toLowerCase())) toSend.push(e.toLowerCase());
      }
      if (toSend.length === 0) return reply.code(400).send({ error: "No admin emails to send to. Add at least one admin email first." });
      const { sendEmail, getEmailConfigError } = await import("../services/email.js");
      const emailMissing = getEmailConfigError();
      if (emailMissing) return reply.code(503).send({ error: emailMissing });
      const { emailLayout } = await import("../services/email-template.js");
      const content = `
        <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Test email (all)</h2>
        <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;">This is a test from the GiveBlack admin panel sent to all admin emails. If you received this, outbound email from GiveBlack is working.</p>
        <p style="color:#999999;font-size:14px;">Sent at ${new Date().toISOString()}</p>
      `;
      let sent = 0;
      let failed = 0;
      let lastFailureMessage = "";
      let firstError: string | undefined;
      for (const email of toSend) {
        try {
          await sendEmail({
            to: email,
            subject: "GiveBlack: Test email",
            html: emailLayout(content),
            tags: ["giveblack", "test-admin"],
          });
          sent++;
        } catch (err) {
          app.log.error({ err, email }, "Send test to all: failed for one");
          lastFailureMessage = err instanceof Error ? err.message : String(err);
          failed++;
          if (!firstError) firstError = err instanceof Error ? err.message : String(err);
        }
      }
      if (sent === 0) {
        return reply.code(503).send({
          error:
            firstError ||
            lastFailureMessage ||
            "Failed to send to any recipient. Check AWS SES credentials and SES_FROM_EMAIL on the server.",
        });
      }
      return { success: true, sent, failed, total: toSend.length };
    }
  );

  app.post(
    "/api/admin/functions/:name",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const { name } = request.params as { name: string };
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (name === "check-connect-status") {
        const orgId = String(body.orgId ?? "");
        const org = await db.query(
          "select stripe_account_id, payouts_enabled from organizations where id = $1 limit 1",
          [orgId]
        );
        const row = org.rows[0] as { stripe_account_id?: string | null; payouts_enabled?: boolean } | undefined;
        return {
          data: {
            connected: Boolean(row?.stripe_account_id),
            accountId: row?.stripe_account_id ?? null,
            charges_enabled: Boolean(row?.stripe_account_id),
            payouts_enabled: Boolean(row?.payouts_enabled),
            details_submitted: Boolean(row?.stripe_account_id)
          },
          error: null
        };
      }

      if (name === "create-connect-account") {
        const orgId = String(body.orgId ?? "");
        if (!env.STRIPE_SECRET_KEY) return reply.code(503).send({ error: { message: "Stripe not configured" } });
        const stripe = getStripe();
        let accountId: string | null = null;
        const org = await db.query("select id, name, stripe_account_id from organizations where id = $1", [orgId]);
        const row = org.rows[0] as { id: string; name: string; stripe_account_id?: string | null } | undefined;
        if (!row) return reply.code(404).send({ error: { message: "Organization not found" } });
        if (row.stripe_account_id) {
          accountId = row.stripe_account_id;
        } else {
          const account = await stripe.accounts.create({
            type: "express",
            business_type: "company",
            metadata: { org_id: row.id, org_name: row.name }
          });
          accountId = account.id;
          await db.query("update organizations set stripe_account_id = $2 where id = $1", [row.id, accountId]);
        }
        const domain = process.env.EXPO_PUBLIC_DOMAIN || "giveblackapp.com";
        const link = await stripe.accountLinks.create({
          account: accountId,
          type: "account_onboarding",
          refresh_url: `https://${domain}/admin/campaigns/${orgId}?connect=refresh`,
          return_url: `https://${domain}/admin/campaigns/${orgId}?connect=complete`
        });
        return { data: { url: link.url, accountId }, error: null };
      }

      if (name === "check-subscription") {
        return { data: { tier: "starter", status: "active", features: [] }, error: null };
      }

      if (name === "create-donation-checkout") {
        if (!env.STRIPE_SECRET_KEY) return reply.code(503).send({ error: { message: "Stripe not configured" } });
        const stripe = getStripe();
        const user = request.user as { sub: string };

        const dOrgId = String(body.orgId ?? "");
        const dCampaignId = String(body.campaignId ?? "");
        const dAmount = Number(body.amount ?? 0);
        const dCurrency = String(body.currency ?? "usd");

        if (!dOrgId || dAmount <= 0) return reply.code(400).send({ error: { message: "orgId and amount are required" } });

        const orgRes = await db.query("select name from organizations where id = $1", [dOrgId]);
        const orgName = (orgRes.rows[0] as Record<string, unknown> | undefined)?.name as string || "Organization";

        let campTitle = "";
        if (dCampaignId) {
          const campRes = await db.query("select title from campaigns where id = $1", [dCampaignId]);
          campTitle = (campRes.rows[0] as Record<string, unknown> | undefined)?.title as string || "";
        }

        const desc = campTitle ? `Donation to ${orgName} - ${campTitle}` : `Donation to ${orgName}`;

        const baseUrl = env.EXPO_PUBLIC_API_URL
          ? env.EXPO_PUBLIC_API_URL.replace(/\/app\/?$/, "").replace(/\/$/, "")
          : `${request.protocol}://${request.hostname}`;

        const session = await stripe.checkout.sessions.create({
          mode: "payment",
          ...(await stripeCheckoutPaymentFields()),
          line_items: [{ price_data: { currency: dCurrency, unit_amount: Math.round(dAmount * 100), product_data: { name: desc } }, quantity: 1 }],
          payment_intent_data: { metadata: { orgId: dOrgId, campaignId: dCampaignId, donorUserId: user.sub, type: "donation" } },
          success_url: `${baseUrl}/api/payments/checkout-success?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${baseUrl}/api/payments/checkout-cancel`,
          metadata: { orgId: dOrgId, campaignId: dCampaignId, donorUserId: user.sub },
        });

        const adminPiId = stripeId(session.payment_intent);
        if (adminPiId) {
          await stripe.paymentIntents.update(adminPiId, {
            metadata: {
              orgId: dOrgId,
              campaignId: dCampaignId || "",
              donorUserId: user.sub,
              type: "donation",
              checkoutSessionId: session.id,
            },
          });
        }

        await db.query(
          `insert into donations (
             org_id, campaign_id, user_id, amount, currency, status, stripe_payment_intent_id,
             education_partner_id, reinvest_opt_in, reinvest_amount, partner_reinvest_amount, general_reinvest_amount
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            dOrgId,
            dCampaignId || null,
            user.sub,
            dAmount,
            dCurrency,
            "pending",
            session.id,
            null,
            false,
            0,
            0,
            0,
          ]
        );

        return { data: { url: session.url, sessionId: session.id }, error: null };
      }

      if (name === "create-checkout") {
        return reply.code(501).send({ error: { message: `${name} not yet migrated to custom backend` } });
      }

      return reply.code(404).send({ error: { message: `Function ${name} not found` } });
    }
  );

  app.post(
    "/api/admin/storage/upload",
    { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] },
    async (request, reply) => {
      const file = await request.file();
      if (!file) return reply.code(400).send({ error: { message: "File required" } });

      // Resolve folder + optimisation profile from ?kind= query param (preferred) or legacy `folder` form field.
      const KIND_CFG: Record<string, { folder: string; maxSidePx: number; jpegQuality: number }> = {
        "donor-avatar":     { folder: "profiles/donor",      maxSidePx: 512,  jpegQuality: 82 },
        "org-logo":         { folder: "profiles/org",        maxSidePx: 512,  jpegQuality: 82 },
        "category-icon":    { folder: "categories",          maxSidePx: 256,  jpegQuality: 80 },
        "org-cover":        { folder: "profiles/org-cover",  maxSidePx: 1600, jpegQuality: 84 },
        "campaign-cover":   { folder: "campaigns/cover",     maxSidePx: 1600, jpegQuality: 84 },
        "campaign-gallery": { folder: "campaigns/gallery",   maxSidePx: 1280, jpegQuality: 82 },
        "misc":             { folder: "misc",                maxSidePx: 1280, jpegQuality: 82 },
      };
      const queryKind = ((request.query as Record<string, string>).kind ?? "").trim().toLowerCase();
      const folderField = file.fields.folder;
      const folderValue =
        folderField && !Array.isArray(folderField) && "value" in folderField
          ? (folderField.value as string)
          : "";
      const resolvedKind = queryKind || folderValue || "misc";
      const cfg = KIND_CFG[resolvedKind] ?? { folder: `admin/${resolvedKind.replace(/[^a-zA-Z0-9-_]/g, "") || "misc"}`, maxSidePx: 1280, jpegQuality: 82 };
      const folder = cfg.folder;
      const safeFolder = folder;

      // Always use a UUID filename so R2 keys are unguessable and cache-safe.
      const fileName = randomUUID();

      const targetDir = path.resolve(process.cwd(), "uploads", safeFolder);
      await fs.mkdir(targetDir, { recursive: true });
      const buffer = await file.toBuffer();
      let optimized: { buffer: Buffer; ext: ".jpg" };
      try {
        optimized = await optimizeUploadImage(buffer, { maxSidePx: cfg.maxSidePx, jpegQuality: cfg.jpegQuality });
      } catch (e) {
        request.log.error({ err: e }, "admin storage image optimize failed");
        return reply.code(400).send({ error: { message: "Unsupported image format. Please upload JPEG or PNG." } });
      }

      // fileName is a bare UUID; append .jpg to match the JPEG bytes produced by sharp.
      const normalizedName = `${fileName}.jpg`;
      const storedPath = `${safeFolder}/${normalizedName}`;

      // Use R2 when configured, otherwise fall back to local disk.
      const { isR2Configured: checkR2, r2PutObject: putR2 } = await import("../lib/storage-r2.js");
      if (checkR2()) {
        try {
          const { url } = await putR2({ key: storedPath, body: optimized.buffer, contentType: "image/jpeg" });
          return { data: { path: storedPath, publicUrl: url }, error: null };
        } catch (e) {
          request.log.error({ err: e }, "admin r2 upload failed");
          return reply.code(502).send({ error: { message: "Upload service unavailable." } });
        }
      }

      const targetFile = path.join(targetDir, normalizedName);
      await fs.writeFile(targetFile, optimized.buffer);
      const publicUrl = `/uploads/${storedPath}`;
      return {
        data: { path: storedPath, publicUrl },
        error: null
      };
    }
  );
};
