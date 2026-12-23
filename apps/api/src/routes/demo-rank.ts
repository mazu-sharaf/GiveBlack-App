import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { db } from "../lib/db.js";

const upsertSchema = z.object({
  user_id: z.string().uuid(),
  amount: z.number().min(0).max(1_000_000),
  donation_count: z.number().int().min(0).max(10_000).default(1),
  note: z.string().max(500).optional().nullable(),
});

const patchSchema = z.object({
  amount: z.number().min(0).max(1_000_000).optional(),
  donation_count: z.number().int().min(0).max(10_000).optional(),
  note: z.string().max(500).optional().nullable(),
});

export const demoRankRoutes: FastifyPluginAsync = async (app) => {
  const adminOnly = { preHandler: [app.authenticate, app.requireRole("admin", "super_admin")] };
  const readRoles = {
    preHandler: [app.authenticate, app.requireRole("admin", "super_admin", "manager", "staff")],
  };

  app.get("/api/admin/demo-rank-donations", readRoles, async (request) => {
    const q = request.query as Record<string, string>;
    const page = Math.max(1, parseInt(q.page || "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(q.limit || "100", 10)));
    const offset = (page - 1) * limit;
    const values: unknown[] = [];
    const where: string[] = [];
    if (q.search) {
      values.push(`%${q.search.trim()}%`);
      where.push(
        `(u.full_name ilike $${values.length} or u.email ilike $${values.length} or dr.note ilike $${values.length})`
      );
    }
    const w = where.length ? `where ${where.join(" and ")}` : "";

    const countRes = await db.query(
      `select count(*)::int as c
       from demo_rank_donations dr
       join users u on u.id = dr.user_id
       ${w}`,
      values
    );
    const total = Number(countRes.rows[0]?.c ?? 0);

    const result = await db.query(
      `select dr.id,
              dr.user_id,
              dr.amount,
              dr.donation_count,
              dr.note,
              dr.created_at,
              dr.updated_at,
              u.full_name as donor_name,
              u.email as donor_email,
              u.avatar_url
       from demo_rank_donations dr
       join users u on u.id = dr.user_id
       ${w}
       order by dr.updated_at desc, dr.created_at desc
       limit $${values.length + 1} offset $${values.length + 2}`,
      [...values, limit, offset]
    );

    return { entries: result.rows, total, page, limit, totalPages: Math.ceil(total / limit) };
  });

  app.post("/api/admin/demo-rank-donations", adminOnly, async (request, reply) => {
    const body = upsertSchema.parse(request.body);
    const userRes = await db.query(`select id, role from users where id = $1`, [body.user_id]);
    if (!userRes.rowCount) return reply.code(404).send({ error: "User not found" });
    const role = String((userRes.rows[0] as { role?: string }).role || "");
    if (role !== "donor" && role !== "user") {
      return reply.code(400).send({ error: "Demo rank entries must be linked to a donor account" });
    }

    const ins = await db.query(
      `insert into demo_rank_donations (user_id, amount, donation_count, note)
       values ($1, $2, $3, $4)
       returning *`,
      [body.user_id, body.amount, body.donation_count, body.note?.trim() || null]
    );
    return { success: true, entry: ins.rows[0] };
  });

  app.patch("/api/admin/demo-rank-donations/:id", adminOnly, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = patchSchema.parse(request.body);
    if (body.amount === undefined && body.donation_count === undefined && body.note === undefined) {
      return reply.code(400).send({ error: "No fields to update" });
    }

    const sets: string[] = ["updated_at = now()"];
    const values: unknown[] = [];
    if (body.amount !== undefined) {
      values.push(body.amount);
      sets.push(`amount = $${values.length}`);
    }
    if (body.donation_count !== undefined) {
      values.push(body.donation_count);
      sets.push(`donation_count = $${values.length}`);
    }
    if (body.note !== undefined) {
      values.push(body.note?.trim() || null);
      sets.push(`note = $${values.length}`);
    }
    values.push(id);

    const res = await db.query(
      `update demo_rank_donations set ${sets.join(", ")} where id = $${values.length} returning *`,
      values
    );
    if (!res.rowCount) return reply.code(404).send({ error: "Not found" });
    return { success: true, entry: res.rows[0] };
  });

  app.delete("/api/admin/demo-rank-donations/:id", adminOnly, async (request, reply) => {
    const { id } = request.params as { id: string };
    const res = await db.query(`delete from demo_rank_donations where id = $1 returning id`, [id]);
    if (!res.rowCount) return reply.code(404).send({ error: "Not found" });
    return { success: true, id };
  });

  app.get("/api/admin/demo-rank-donations/donor-search", readRoles, async (request) => {
    const q = String((request.query as { q?: string }).q || "").trim();
    if (!q || q.length < 2) return { users: [] };
    const res = await db.query(
      `select id, full_name, email, avatar_url
       from users
       where role in ('donor', 'user')
         and (full_name ilike $1 or email ilike $1)
       order by full_name nulls last, email
       limit 20`,
      [`%${q}%`]
    );
    return { users: res.rows };
  });
};
