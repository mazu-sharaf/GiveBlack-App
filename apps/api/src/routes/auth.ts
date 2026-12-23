import { randomInt } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../lib/db.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { generateRefreshToken, hashToken } from "../lib/tokens.js";
import { env } from "../config/env.js";
import { notifyAdminsNewCharityRequest } from "../services/admin-notify.js";

const donorSignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(2).max(120),
  zipCode: z.string().optional(),
  collegeAttended: z.boolean().optional()
});

const charitySignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(2).max(120),
  contact_phone: z
    .string()
    .trim()
    .min(1)
    .refine((v) => {
      const digits = v.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15;
    }),
  charityName: z.string().min(2),
  category: z.string().optional(),
  categoryId: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  url: z.string().optional(),
  bank_name: z.string().trim().max(200).optional(),
  account_holder_name: z.string().trim().max(200).optional(),
  routing_number: z.string().trim().max(32).optional(),
  account_last4: z.string().trim().max(4).optional(),
  account_number: z.string().trim().max(32).optional(),
  tax_id: z.string().trim().max(50).optional(),
  logo_url: z.string().trim().max(2000).optional(),
  cover_image_url: z.string().trim().max(2000).optional(),
  draft_campaign_title: z.string().trim().max(200).optional(),
  draft_campaign_description: z.string().trim().max(5000).optional(),
  draft_campaign_story: z.string().trim().max(5000).optional(),
  draft_campaign_about: z.string().trim().max(5000).optional(),
  draft_campaign_goal: z.coerce.number().min(0).max(10_000_000).optional(),
  draft_campaign_location: z.string().trim().max(500).optional(),
  draft_campaign_image_url: z.string().trim().max(2000).optional(),
  draft_campaign_gallery_urls: z.array(z.string().trim().max(2000)).max(5).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  /** Donor and charity use separate login screens but may share the same email. */
  loginAs: z.enum(["donor", "charity"]).optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(24)
});

const roleSchema = z.enum(["super_admin", "admin", "charity_owner", "donor"]);
type Role = z.infer<typeof roleSchema>;

function makeAccessToken(app: { jwt: { sign: (payload: Record<string, unknown>, opts: Record<string, unknown>) => string } }, user: { id: string; email: string; role: Role }): string {
  return app.jwt.sign(
    { role: user.role, email: user.email },
    {
      sub: user.id,
      expiresIn: env.JWT_ACCESS_TTL
    }
  );
}

type JwtApp = { jwt: { sign: (payload: Record<string, unknown>, opts: Record<string, unknown>) => string } };

/** Create refresh session + access token (used by login and donor signup). */
export async function issueSessionForUser(
  app: JwtApp,
  request: { headers: Record<string, string | string[] | undefined>; ip?: string },
  user: { id: string; email: string; role: Role },
  opts?: { sessionRole?: Role }
): Promise<{ accessToken: string; refreshToken: string }> {
  const refreshToken = generateRefreshToken();
  const refreshHash = hashToken(refreshToken);
  const expiresAt = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000);
  await db.query(
    `insert into user_sessions (user_id, refresh_token_hash, session_role, user_agent, ip_address, expires_at)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      user.id,
      refreshHash,
      opts?.sessionRole ?? null,
      request.headers["user-agent"] ?? null,
      request.ip ?? null,
      expiresAt,
    ]
  );
  const roleForToken = opts?.sessionRole ?? user.role;
  return {
    accessToken: makeAccessToken(app, { ...user, role: roleForToken }),
    refreshToken,
  };
}

/**
 * Claim any succeeded guest donations (user_id IS NULL) whose donor_email matches
 * the newly created account's email, and roll their totals into donor_stats.
 */
async function claimGuestDonations(userId: string, email: string): Promise<void> {
  // Step 1: assign unclaimed succeeded guest donations to the new user
  await db.query(
    `update donations
     set user_id = $1
     where user_id is null
       and lower(trim(donor_email)) = lower(trim($2))
       and status = 'succeeded'`,
    [userId, email]
  );

  // Step 2: recompute donor_stats from the source-of-truth donations rows.
  // Using a full recompute (rather than accumulating from RETURNING) prevents
  // double-counting in the rare case where the Stripe webhook already resolved
  // the same donation via its email-lookup path and incremented donor_stats.
  await db.query(
    `insert into donor_stats (user_id, total_amount_cents, donation_count, first_donation_at, last_donation_at)
     select $1,
            coalesce(sum((amount * 100)::bigint), 0),
            count(*),
            min(created_at),
            max(created_at)
     from donations
     where user_id = $1
       and status = 'succeeded'
     on conflict (user_id) do update set
       total_amount_cents = excluded.total_amount_cents,
       donation_count     = excluded.donation_count,
       first_donation_at  = excluded.first_donation_at,
       last_donation_at   = excluded.last_donation_at`,
    [userId]
  );
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  // Donor signup endpoint
  app.post("/api/auth/signup/donor", async (request, reply) => {
    const body = donorSignupSchema.parse(request.body);
    const email = body.email.toLowerCase();
    const existing = await db.query("select id from users where email = $1 limit 1", [email]);
    if (existing.rowCount) {
      return reply.code(409).send({ error: "Email already in use" });
    }

    const passwordHash = await hashPassword(body.password);
    const created = await db.query(
      `insert into users (email, full_name, password_hash, role)
       values ($1, $2, $3, $4)
       returning id, email, full_name as name, role`,
      [email, body.name, passwordHash, "donor"]
    );
    const user = created.rows[0] as { id: string; email: string; name: string; role: Role };

    // Store additional profile data
    if (body.zipCode || body.collegeAttended !== undefined) {
      await db.query(
        `insert into profiles (id, name, email, user_type, zip_code, college_attended) 
         values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set
           zip_code = excluded.zip_code,
           college_attended = excluded.college_attended`,
        [user.id, body.name, email, "donor", body.zipCode || null, body.collegeAttended || false]
      ).catch(() => {}); // Ignore profile errors
    }

    // Claim any guest donations made with this email before account creation
    await claimGuestDonations(user.id, email).catch((err) => {
      app.log.warn({ err, userId: user.id, email }, "Failed to claim guest donations on signup");
    });

    const tokens = await issueSessionForUser(app, request, {
      id: user.id,
      email: user.email,
      role: user.role,
    });

    // Fire-and-forget: welcome email to new donor
    void (async () => {
      try {
        const { sendEmail } = await import("../services/email.js");
        const { emailLayout, ctaButton, escapeEmailHtml } = await import("../services/email-template.js");
        const firstName = body.name.trim().split(" ")[0];
        const appUrl = process.env.APP_URL || "https://giveblackapp.com";
        const content = `
          <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Welcome to GiveBlack, ${escapeEmailHtml(firstName)}!</h2>
          <p style="color:#cccccc;margin:0 0 16px 0;font-size:16px;line-height:1.6;">
            Thank you for joining our community of givers. GiveBlack connects donors like you with Black-led
            education and community programs that are making a real difference.
          </p>
          <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;line-height:1.6;">
            Browse organizations, support campaigns, and invite your friends to join the movement.
          </p>
          ${ctaButton(appUrl, "Start Exploring")}
        `;
        await sendEmail({
          to: email,
          subject: `Welcome to GiveBlack, ${firstName}!`,
          html: emailLayout(content),
          tags: ["giveblack", "welcome"],
        });
      } catch (err) {
        app.log.warn({ err, email }, "Failed to send donor welcome email");
      }
    })();

    return reply.code(201).send({
      success: true,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: { id: user.id, email: user.email, name: user.name, role: user.role, type: "donor" },
    });
  });

  // Charity signup endpoint (creates pending charity request)
  app.post("/api/auth/signup/charity", async (request, reply) => {
    const body = charitySignupSchema.parse(request.body);
    const email = body.email.toLowerCase();
    const existing = await db.query(
      "select id, email, full_name, role, password_hash, disabled_at from users where email = $1 limit 1",
      [email]
    );
    const existingUser = existing.rows[0] as
      | {
          id: string;
          email: string;
          full_name: string;
          role: Role;
          password_hash: string | null;
          disabled_at?: string | null;
        }
      | undefined;

    const isExisting = Boolean(existingUser);
    let user: { id: string; email: string; name: string; role: Role };
    if (existingUser) {
      if (existingUser.disabled_at) return reply.code(403).send({ error: "This account has been disabled." });
      if (!existingUser.password_hash) {
        return reply.code(409).send({
          error:
            "This email already exists with social sign-in. Please sign in first, then request charity access with that account.",
        });
      }
      const ok = await verifyPassword(body.password, existingUser.password_hash);
      if (!ok) return reply.code(401).send({ error: "Invalid credentials" });
      user = { id: existingUser.id, email: existingUser.email, name: existingUser.full_name, role: existingUser.role };
    } else {
      const passwordHash = await hashPassword(body.password);
      // Create user with charity_owner role (pending approval)
      const created = await db.query(
        `insert into users (email, full_name, password_hash, role)
         values ($1, $2, $3, $4)
         returning id, email, full_name as name, role`,
        [email, body.name, passwordHash, "charity_owner"]
      );
      user = created.rows[0] as { id: string; email: string; name: string; role: Role };
    }

    let categoryLabel = body.category?.trim() || "other";
    if (body.categoryId) {
      const catRow = await db.query("select name from categories where id = $1 limit 1", [body.categoryId]);
      const name = (catRow.rows[0] as { name?: string } | undefined)?.name;
      if (name) categoryLabel = name;
    }

    // Store charity request details
    try {
      const reqIns = await db.query(
        `insert into charity_requests (
           user_id, charity_name, contact_name, contact_email, contact_phone, category, description, website, status,
           tax_id, bank_name, account_holder_name, account_number, account_last4, routing_number,
           logo_url, cover_image_url,
           draft_campaign_title, draft_campaign_description, draft_campaign_story, draft_campaign_about,
           draft_campaign_goal, draft_campaign_location, draft_campaign_image_url, draft_campaign_gallery_urls
         )
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
         returning id`,
        [
          user.id,
          body.charityName,
          body.name,
          email,
          body.contact_phone.trim(),
          categoryLabel,
          body.description || "",
          body.url || "",
          "pending",
          body.tax_id?.trim() || null,
          body.bank_name?.trim() || null,
          body.account_holder_name?.trim() || null,
          body.account_number?.trim() || null,
          body.account_last4?.trim() || null,
          body.routing_number?.trim() || null,
          body.logo_url?.trim() || null,
          body.cover_image_url?.trim() || null,
          body.draft_campaign_title?.trim() || null,
          body.draft_campaign_description?.trim() || null,
          body.draft_campaign_story?.trim() || null,
          body.draft_campaign_about?.trim() || null,
          body.draft_campaign_goal ?? null,
          body.draft_campaign_location?.trim() || null,
          body.draft_campaign_image_url?.trim() || null,
          body.draft_campaign_gallery_urls?.length
            ? JSON.stringify(body.draft_campaign_gallery_urls)
            : null,
        ]
      );
      const requestId = (reqIns.rows[0] as { id: string } | undefined)?.id;
      if (requestId) {
        await notifyAdminsNewCharityRequest({
          requestId,
          charityName: body.charityName,
          contactName: body.name,
          contactEmail: email,
        }).catch((err) => {
          app.log.warn({ err, msg: "Failed to notify admins of charity request" });
        });
      }
    } catch (err) {
      app.log.warn({ err, msg: "Failed to insert charity request" });
    }

    // Store profile
    const profileCategory = categoryLabel;
    await db.query(
      `insert into profiles (id, name, email, user_type, charity_name, charity_category, charity_description, charity_url)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (id) do update set
         charity_name = excluded.charity_name,
         charity_category = excluded.charity_category,
         charity_description = excluded.charity_description,
         charity_url = excluded.charity_url`,
      [
        user.id,
        body.name,
        email,
        // Preserve donor identity if this is an existing donor account.
        isExisting ? "donor" : "charity",
        body.charityName,
        profileCategory,
        body.description || "",
        body.url || "",
      ]
    ).catch((err) => {
      app.log.warn({ err, msg: "Failed to insert charity profile" });
    });

    return reply.code(201).send({
      success: true,
      user: { id: user.id, email: user.email, name: body.name, role: user.role, type: "charity" },
    });
  });

  // Legacy signup endpoint (backwards compatibility)
  app.post("/api/auth/signup", async (request, reply) => {
    // Forward to donor signup for backwards compatibility
    const body = donorSignupSchema.parse(request.body);
    const email = body.email.toLowerCase();
    const existing = await db.query("select id from users where email = $1 limit 1", [email]);
    if (existing.rowCount) {
      return reply.code(409).send({ error: "Email already in use" });
    }

    const passwordHash = await hashPassword(body.password);
    const created = await db.query(
      `insert into users (email, full_name, password_hash, role)
       values ($1, $2, $3, $4)
       returning id, email, full_name as name, role`,
      [email, body.name, passwordHash, "donor"]
    );
    const user = created.rows[0] as { id: string; email: string; name: string; role: Role };

    if (body.zipCode || body.collegeAttended !== undefined) {
      await db.query(
        `insert into profiles (id, name, email, user_type, zip_code, college_attended) 
         values ($1, $2, $3, $4, $5, $6)
         on conflict (id) do update set
           zip_code = excluded.zip_code,
           college_attended = excluded.college_attended`,
        [user.id, body.name, email, "donor", body.zipCode || null, body.collegeAttended || false]
      ).catch(() => {});
    }

    // Claim any guest donations made with this email before account creation
    await claimGuestDonations(user.id, email).catch((err) => {
      app.log.warn({ err, userId: user.id, email }, "Failed to claim guest donations on signup");
    });

    const tokens = await issueSessionForUser(app, request, {
      id: user.id,
      email: user.email,
      role: user.role,
    });

    return reply.code(201).send({
      success: true,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: { id: user.id, email: user.email, name: user.name, role: user.role, type: "donor" },
    });
  });

  app.post("/api/auth/login", async (request, reply) => {
    const body = loginSchema.parse(request.body);
    const userQuery = await db.query(
      "select id, email, full_name, role, password_hash, disabled_at from users where email = $1 limit 1",
      [body.email.toLowerCase()]
    );
    if (!userQuery.rowCount) return reply.code(401).send({ error: "Invalid credentials" });

    const user = userQuery.rows[0] as {
      id: string;
      email: string;
      full_name: string;
      role: Role;
      password_hash: string | null;
      disabled_at?: string | null;
    };

    if (user.disabled_at) return reply.code(403).send({ error: "This account has been disabled." });

    if (!user.password_hash) {
      return reply.code(401).send({
        error: "This account uses social sign-in. Continue with Google or Apple.",
      });
    }

    const ok = await verifyPassword(body.password, user.password_hash);
    if (!ok) return reply.code(401).send({ error: "Invalid credentials" });

    // A password alone never opens a staff session: admin access goes through Google or an email code.
    const isStaff = ["admin", "super_admin", "manager", "staff"].includes(user.role);
    const desired =
      body.loginAs === "charity" ? ("charity_owner" as Role) : isStaff ? ("donor" as Role) : user.role;

    // For charity sessions, require that their charity request is approved
    if (desired === "charity_owner") {
      try {
        const reqRes = await db.query(
          "select status from charity_requests where user_id = $1 order by created_at desc limit 1",
          [user.id]
        );
        const status = (reqRes.rows[0] as { status: string } | undefined)?.status;
        if (status !== "approved") {
          return reply.code(403).send({ error: "Your charity account is not approved yet." });
        }
      } catch (e) {
        app.log.error({ err: e, msg: "Failed to load charity request status" });
        return reply.code(403).send({ error: "Your charity account is not approved yet." });
      }
    }

    // Claim any guest donations made with this email before this login
    if (desired === "donor") {
      await claimGuestDonations(user.id, user.email).catch((err) => {
        app.log.warn({ err, userId: user.id, email: user.email }, "Failed to claim guest donations on login");
      });
    }

    const tokens = await issueSessionForUser(
      app,
      request,
      { id: user.id, email: user.email, role: user.role },
      { sessionRole: desired }
    );

    // Get profile data
    let profileData: Record<string, unknown> = {};
    try {
      const profileQuery = await db.query(
        "select user_type, zip_code, college_attended, charity_name, charity_category, charity_description, charity_url from profiles where id = $1 limit 1",
        [user.id]
      );
      if (profileQuery.rowCount) {
        profileData = profileQuery.rows[0];
      }
    } catch (e) {
      // Profile table may not exist or have these columns
    }

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.full_name,
        role: desired,
        type: desired === "charity_owner" ? "charity" : (profileData.user_type || "donor"),
        zipCode: profileData.zip_code,
        collegeAttended: profileData.college_attended,
        charityName: profileData.charity_name,
        charityCategory: profileData.charity_category,
        charityDescription: profileData.charity_description,
        charityUrl: profileData.charity_url
      }
    };
  });

  app.post("/api/auth/refresh", async (request, reply) => {
    const body = refreshSchema.parse(request.body);
    const oldHash = hashToken(body.refreshToken);
    const sessionQuery = await db.query(
      `select s.id, s.user_id, s.expires_at, s.session_role, u.email, u.role, u.disabled_at
       from user_sessions s
       join users u on u.id = s.user_id
       where s.refresh_token_hash = $1 and s.revoked_at is null
       limit 1`,
      [oldHash]
    );
    if (!sessionQuery.rowCount) return reply.code(401).send({ error: "Invalid refresh token" });

    const session = sessionQuery.rows[0] as {
      id: string;
      user_id: string;
      email: string;
      role: Role;
      session_role?: Role | null;
      expires_at: string;
      disabled_at?: string | null;
    };
    if (session.disabled_at) return reply.code(403).send({ error: "This account has been disabled." });
    if (new Date(session.expires_at).getTime() < Date.now()) {
      return reply.code(401).send({ error: "Refresh token expired" });
    }

    const nextRefreshToken = generateRefreshToken();
    await db.query("update user_sessions set refresh_token_hash = $2 where id = $1", [
      session.id,
      hashToken(nextRefreshToken)
    ]);

    const desired = session.session_role ? roleSchema.parse(session.session_role) : roleSchema.parse(session.role);
    if (desired === "charity_owner") {
      const reqRes = await db.query(
        "select status from charity_requests where user_id = $1 order by created_at desc limit 1",
        [session.user_id]
      );
      const status = (reqRes.rows[0] as { status: string } | undefined)?.status;
      if (status !== "approved") {
        return reply.code(403).send({ error: "Your charity account is not approved yet." });
      }
    }

    return {
      accessToken: makeAccessToken(app, {
        id: session.user_id,
        email: session.email,
        role: desired,
      }),
      refreshToken: nextRefreshToken,
    };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const body = refreshSchema.extend({ pushToken: z.string().max(255).optional() }).parse(request.body);
    const tokenHash = hashToken(body.refreshToken);
    if (body.pushToken) {
      // Stop account notifications on this device; only the session owner can disable its token.
      await db.query(
        `update device_push_tokens set disabled_at = now(), updated_at = now()
         where expo_push_token = $1
           and user_id in (select user_id from user_sessions where refresh_token_hash = $2)`,
        [body.pushToken, tokenHash]
      );
    }
    await db.query("update user_sessions set revoked_at = now() where refresh_token_hash = $1", [tokenHash]);
    return reply.code(204).send();
  });

  app.get("/api/auth/me", { preHandler: [app.authenticate] }, async (request) => {
    const user = request.user as { sub: string; role: Role; email: string };
    return {
      id: user.sub,
      role: user.role,
      email: user.email
    };
  });

  const resetAttempts = new Map<string, { count: number; resetAt: number }>();

  app.post("/api/auth/request-password-reset", async (request, reply) => {
    const body = z.object({ email: z.string().email() }).parse(request.body);
    const email = body.email.toLowerCase();

    const now = Date.now();
    const key = email;
    const entry = resetAttempts.get(key);
    if (entry && entry.resetAt > now && entry.count >= 3) {
      return reply.code(429).send({ error: "Too many requests. Please try again later." });
    }
    if (!entry || entry.resetAt <= now) {
      resetAttempts.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    } else {
      entry.count++;
    }

    const userQuery = await db.query(
      "select id, email from users where email = $1 limit 1",
      [email]
    );

    if (!userQuery.rowCount) {
      return { success: true, message: "If that email exists, a reset code has been sent." };
    }

    const userId = userQuery.rows[0].id as string;
    const resetCode = randomInt(100000, 1000000).toString();
    const { hashToken: hashT } = await import("../lib/tokens.js");
    const tokenHash = hashT(resetCode);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await db.query(
      `insert into password_reset_tokens (user_id, token_hash, expires_at)
       values ($1, $2, $3)`,
      [userId, tokenHash, expiresAt]
    );

    if (process.env.NODE_ENV !== "production") {
      app.log.info({ resetCode, email }, "DEV: Password reset code generated");
    }

    try {
      const { sendEmail } = await import("../services/email.js");
      const { emailLayout } = await import("../services/email-template.js");
      const content = `
        <h2 style="color:#ffffff;margin:0 0 8px 0;font-size:22px;">Password Reset</h2>
        <p style="color:#cccccc;margin:0 0 24px 0;font-size:16px;">Use the code below to reset your password. This code expires in 30 minutes.</p>
        <div style="background:#1a1a1a;border:2px solid #1cbf72;border-radius:12px;padding:24px;text-align:center;margin-bottom:24px;">
          <span style="font-size:36px;font-weight:bold;letter-spacing:8px;color:#1cbf72;">${resetCode}</span>
        </div>
        <p style="color:#666666;font-size:13px;">If you did not request this reset, you can safely ignore this email.</p>
      `;
      await sendEmail({
        to: email,
        subject: "Your GiveBlack Password Reset Code",
        html: emailLayout(content),
        tags: ["giveblack", "password-reset"],
      });
    } catch (emailErr) {
      app.log.error({ err: emailErr, email }, "Failed to send password reset email");
    }

    return { success: true, message: "If that email exists, a reset code has been sent." };
  });

  const resetConfirmAttempts = new Map<string, { count: number; resetAt: number }>();

  app.post("/api/auth/reset-password", async (request, reply) => {
    const body = z.object({
      email: z.string().email(),
      code: z.string().length(6),
      newPassword: z.string().min(6)
    }).parse(request.body);

    const email = body.email.toLowerCase();

    const now = Date.now();
    const entry = resetConfirmAttempts.get(email);
    if (entry && entry.resetAt > now && entry.count >= 5) {
      return reply.code(429).send({ error: "Too many attempts. Please request a new code." });
    }
    if (!entry || entry.resetAt <= now) {
      resetConfirmAttempts.set(email, { count: 1, resetAt: now + 15 * 60 * 1000 });
    } else {
      entry.count++;
    }

    const { hashToken: hashT } = await import("../lib/tokens.js");
    const codeHash = hashT(body.code);

    const tokenQuery = await db.query(
      `select prt.id, prt.user_id, prt.expires_at
       from password_reset_tokens prt
       join users u on u.id = prt.user_id
       where prt.token_hash = $1 and u.email = $2 and prt.used_at is null
       order by prt.created_at desc
       limit 1`,
      [codeHash, email]
    );

    if (!tokenQuery.rowCount) {
      return reply.code(400).send({ error: "Invalid or expired reset code" });
    }

    const row = tokenQuery.rows[0] as { id: string; user_id: string; expires_at: string };
    if (new Date(row.expires_at).getTime() < Date.now()) {
      return reply.code(400).send({ error: "Reset code has expired" });
    }

    const newHash = await hashPassword(body.newPassword);
    await db.query("update users set password_hash = $2, updated_at = now() where id = $1", [
      row.user_id,
      newHash
    ]);
    await db.query("update password_reset_tokens set used_at = now() where id = $1", [row.id]);
    await db.query("update user_sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [row.user_id]);

    return { success: true, message: "Password has been reset. Please log in with your new password." };
  });

  /** In-app account deletion (App Store 5.1.1(v)). Donor accounts only; platform and charity accounts are blocked. */
  app.post("/api/auth/delete-account", { preHandler: [app.authenticate] }, async (request, reply) => {
    const jwtUser = request.user as { sub: string; role?: string };
    const userId = String(jwtUser.sub || "").trim();
    if (!userId) return reply.code(401).send({ error: "Unauthorized" });

    const rowRes = await db.query(`select id, email, role from users where id = $1 limit 1`, [userId]);
    if (!rowRes.rowCount) {
      return reply.code(404).send({ error: "Account not found" });
    }
    const row = rowRes.rows[0] as { id: string; email: string; role: string };
    const role = String(row.role || "").toLowerCase();

    if (["super_admin", "admin", "manager", "staff"].includes(role)) {
      return reply.code(403).send({
        error: "This account cannot be deleted from the app. Use the admin backoffice or contact support.",
      });
    }
    if (role === "charity_owner") {
      return reply.code(403).send({
        error:
          "Charity accounts must contact support to close the organization and delete the account. Email " +
          (env.SUPPORT_EMAIL || "support@giveblackapp.com") +
          ".",
      });
    }
    if (role !== "donor") {
      return reply.code(403).send({ error: "This account type cannot be deleted from the app." });
    }

    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(`delete from profiles where id = $1`, [userId]);
      await client.query(`delete from users where id = $1`, [userId]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      request.log.error({ err: e, userId }, "delete-account failed");
      return reply.code(500).send({ error: "Could not delete account. Please try again or contact support." });
    } finally {
      client.release();
    }

    return { success: true, message: "Account deleted" };
  });
};
