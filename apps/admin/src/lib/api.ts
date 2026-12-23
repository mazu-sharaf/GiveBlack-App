const TOKEN_KEY = "gb_admin_api_token";

/**
 * Browser base for paths like `/api/admin/...`.
 * Production admin SPA runs on admin.giveblackapp.com — API is always same-host `/app` (nginx → Node).
 * Local dev: Node serves `/api` at origin root; strip trailing `/app` from localhost VITE_API_URL when needed.
 */
export function getApiBaseUrl(): string {
  if (typeof window !== "undefined") {
    if (import.meta.env.PROD) {
      return `${window.location.origin}/app`.replace(/\/$/, "");
    }

    let base = String(import.meta.env.VITE_API_URL || "").trim().replace(/\/$/, "");
    if (
      base.endsWith("/app") &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/app$/i.test(base)
    ) {
      base = base.slice(0, -4);
    }
    if (base) return base;
    return `${window.location.origin}/app`.replace(/\/$/, "");
  }

  let base = String(import.meta.env.VITE_API_URL || "").trim().replace(/\/$/, "");
  return base || "https://admin.giveblackapp.com/app";
}

/**
 * Turn API-stored paths into absolute URLs for <img src>.
 * Uploads live at `{origin}/uploads/...` (nginx → Node). `VITE_API_URL` is often
 * `https://domain/app` for JSON routes: do not prefix `/uploads/` with `/app` or images 404.
 *
 * In the browser, `/uploads/*` is resolved with `window.location.origin` first so campaign
 * pages still load images if `VITE_API_URL` was wrong at build time (e.g. localhost baked in).
 * Absolute URLs that point at localhost while the page is on a public host are rewritten.
 */
export function resolveImageUrl(url?: string | null): string {
  if (url == null) return "";
  const s = String(url).trim();
  if (!s) return "";

  if (s.startsWith("http://") || s.startsWith("https://")) {
    if (typeof window !== "undefined" && window.location?.origin) {
      try {
        const u = new URL(s);
        const srcLocal = u.hostname === "localhost" || u.hostname === "127.0.0.1";
        const pageLocal =
          window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
        if (srcLocal && !pageLocal && u.pathname.startsWith("/uploads/")) {
          return `${window.location.origin}${u.pathname}${u.search}`;
        }
      } catch {
        /* ignore */
      }
    }
    return s;
  }

  let path = s.startsWith("/") ? s : `/${s}`;
  if (path.startsWith("/app/uploads/")) {
    path = `/uploads/${path.slice("/app/uploads/".length)}`;
  }

  const base = getApiBaseUrl();

  if (path.startsWith("/uploads/")) {
    if (typeof window !== "undefined" && window.location?.origin) {
      return `${window.location.origin}${path}`;
    }
    const siteRoot = base.replace(/\/app$/, "");
    if (siteRoot) return `${siteRoot}${path}`;
    return path;
  }

  return `${base}${s.startsWith("/") ? "" : "/"}${s}`;
}

export function getApiToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setApiToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function hasApiConfig(): boolean {
  return true;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getApiToken();
  const url = `${getApiBaseUrl()}${path}`;
  const hasJsonBody = options.body !== undefined && options.body !== null;
  const controller = new AbortController();
  const timeoutMs = 30_000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(hasJsonBody ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Request timed out. Check your connection and hard-refresh the admin panel.");
    }
    throw new Error("Unable to reach server. Please try again.");
  } finally {
    clearTimeout(timeout);
  }
  if (res.status === 401) {
    setApiToken(null);
    localStorage.removeItem("gb_admin_auth");
    window.location.href = "/login";
    throw new Error("Session expired. Please log in again.");
  }
  if (!res.ok) {
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      throw new Error(
        "Admin API returned HTML instead of JSON. Hard-refresh the page (Ctrl+Shift+R). If this persists, the API URL may be misconfigured.",
      );
    }
    const err = (await res.json().catch(() => ({}))) as unknown;
    const e = err as Record<string, unknown>;
    const raw =
      (typeof e.error === "string" && e.error) ||
      (typeof e.message === "string" && e.message) ||
      (typeof e.error === "object" && e.error && typeof (e.error as any).message === "string" && (e.error as any).message) ||
      (typeof (e as any).error?.details === "string" && (e as any).error.details) ||
      "";
    throw new Error(raw || res.statusText);
  }
  return res.json();
}

export async function loginViaApi(email: string, password: string) {
  const url = `${getApiBaseUrl()}/api/admin/login`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    throw new Error("Unable to reach server. Please try again.");
  }

  const body = (await res.json().catch(
    () =>
      ({} as {
        error?: string;
        success?: boolean;
        token?: string;
        twoFactorRequired?: boolean;
        tempToken?: string;
        role?: string;
        name?: string;
      })
  )) as {
    error?: string;
    success?: boolean;
    token?: string;
    twoFactorRequired?: boolean;
    tempToken?: string;
    role?: string;
    name?: string;
  };

  if (res.status === 400) {
    throw new Error(body.error || "Email and password are required.");
  }
  if (res.status === 401) {
    throw new Error("Incorrect email or password.");
  }
  if (res.status === 403) {
    throw new Error(body.error || "You do not have admin access.");
  }
  if (!res.ok) {
    throw new Error(body.error || "Login failed. Please try again.");
  }

  if (!body.success) throw new Error("Login failed. Please try again.");

  if (body.twoFactorRequired) {
    if (!body.tempToken) throw new Error("2FA challenge missing. Please try again.");
    return { twoFactorRequired: true as const, tempToken: body.tempToken, role: body.role || "admin", name: body.name || email };
  }

  if (!body.token) throw new Error("Login failed. Please try again.");
  setApiToken(body.token);
  return { token: body.token, role: body.role || "admin", name: body.name || email };
}

export async function startAdminEmailOtp(email: string): Promise<{ success: boolean; message?: string }> {
  return request<{ success: boolean; message?: string }>("/api/admin/login/otp/start", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function verifyAdminEmailOtp(email: string, code: string) {
  const res = await request<{ success: boolean; token: string; role: string; name: string; email?: string }>("/api/admin/login/otp/verify", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
  if (res.token) setApiToken(res.token);
  return res;
}

export async function verifyGoogleAdmin(idToken: string) {
  const res = await request<{ success: boolean; token: string; role: string; name: string; email?: string }>("/api/admin/auth/google/verify", {
    method: "POST",
    body: JSON.stringify({ idToken }),
  });
  if (res.token) setApiToken(res.token);
  return res;
}

export interface QueryOptions {
  select?: string;
  filters?: Array<{ column: string; op: string; value: unknown }>;
  order?: { column: string; ascending?: boolean };
  limit?: number;
  offset?: number;
  orRaw?: string;
  single?: boolean;
  count?: "exact";
  head?: boolean;
}

export async function dbQuery<T = Record<string, unknown>>(
  table: string,
  opts?: QueryOptions
): Promise<{ data: T[]; count?: number }> {
  return request("/api/admin/db/query", {
    method: "POST",
    body: JSON.stringify({ table, ...opts }),
  });
}

export async function dbQuerySingle<T = Record<string, unknown>>(
  table: string,
  opts?: Omit<QueryOptions, "single">
): Promise<{ data: T | null }> {
  return request("/api/admin/db/query", {
    method: "POST",
    body: JSON.stringify({ table, ...opts, single: true }),
  });
}

export async function dbMutate(
  table: string,
  operation: string,
  data: Record<string, unknown>,
  filters?: Array<{ column: string; op: string; value: unknown }>
) {
  return request<{ success: boolean; data?: unknown }>("/api/admin/db/mutate", {
    method: "POST",
    body: JSON.stringify({ table, operation, data, filters }),
  });
}

export async function fetchLedger(params?: { page?: number; limit?: number; account_type?: string }) {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.limit) q.set("limit", String(params.limit));
  if (params?.account_type) q.set("account_type", params.account_type);
  return request<{ entries: Record<string, unknown>[]; total: number; summary?: Record<string, number> }>(`/api/admin/ledger?${q}`);
}

export interface PaymentRecord {
  id: string;
  type: "donation" | "subscription" | "payout" | "topup";
  amount: number;
  refunded: number;
  status: string;
  created_at: string;
  reference: string | null;
  org_id: string | null;
  org_name: string | null;
  party: string | null;
  detail: string | null;
}

export async function fetchPaymentRecords(params: { type?: string; status?: string; search?: string; page?: number; limit?: number }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v));
  return request<{
    records: PaymentRecord[];
    total: number;
    totalPages: number;
    totals: { money_in: number; paid_out: number; refunded: number };
  }>(`/api/admin/payment-records?${q}`);
}

export interface AdminOverview {
  totals: { all_time: number; all_time_count: number; last_30: number; last_30_count: number; prev_30: number; donors: number; platform_fees: number };
  daily: { date: string; amount: number; count: number }[];
  attention: Record<
    | "charity_requests" | "volunteers" | "community_campaigns" | "disputes" | "unconfirmed_payouts"
    | "failed_payouts" | "failed_plan_payments" | "orgs_without_bank",
    number
  >;
  plans: { tier: string; count: number }[];
  recent: { id: string; amount: number; refunded_amount: number; status: string; created_at: string; org_name: string | null; donor_name: string }[];
  top_orgs: { id: string; name: string; amount: number; count: number }[];
  top_donors: { name: string; email: string; amount: number; count: number }[];
}

export async function fetchAdminOverview() {
  return request<AdminOverview>("/api/admin/overview");
}

export async function fetchSubscriptions() {
  return request<{ subscriptions: Record<string, unknown>[] }>("/api/admin/subscriptions");
}

export interface DonorRecipientRow {
  id: string;
  email: string;
  full_name: string;
  role: string;
}

/** Paginated non–staff users for notification targeting (admin/super_admin only). */
export async function fetchDonorRecipients(params: { q?: string; page?: number; limit?: number }) {
  const q = new URLSearchParams();
  if (params.q?.trim()) q.set("q", params.q.trim());
  if (params.page) q.set("page", String(params.page));
  if (params.limit) q.set("limit", String(params.limit));
  const qs = q.toString();
  return request<{ donors: DonorRecipientRow[]; total: number }>(
    `/api/admin/notifications/donor-recipients${qs ? `?${qs}` : ""}`
  );
}

/** All donor ids matching search, for “select all matching” (admin/super_admin only). */
export async function fetchDonorRecipientIds(q?: string) {
  const params = new URLSearchParams();
  if (q?.trim()) params.set("q", q.trim());
  const qs = params.toString();
  return request<{ ids: string[]; total: number }>(
    `/api/admin/notifications/donor-recipient-ids${qs ? `?${qs}` : ""}`
  );
}

/** Push + in-app notification to selected donor user ids (admin/super_admin only). No email. */
export async function sendNotificationsToUserIds(payload: {
  userIds: string[];
  pushTitle: string;
  pushBody: string;
}) {
  return request<{ success: boolean; users: number; pushTokens: number }>(
    "/api/admin/notifications/send-to-users",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

/** Paginated charity_owner accounts for admin push targeting. */
export async function fetchCharityRecipients(params: { q?: string; page?: number; limit?: number }) {
  const q = new URLSearchParams();
  if (params.q?.trim()) q.set("q", params.q.trim());
  if (params.page) q.set("page", String(params.page));
  if (params.limit) q.set("limit", String(params.limit));
  const qs = q.toString();
  return request<{ charities: DonorRecipientRow[]; total: number }>(
    `/api/admin/notifications/charity-recipients${qs ? `?${qs}` : ""}`
  );
}

export async function fetchCharityRecipientIds(q?: string) {
  const params = new URLSearchParams();
  if (q?.trim()) params.set("q", q.trim());
  const qs = params.toString();
  return request<{ ids: string[]; total: number }>(
    `/api/admin/notifications/charity-recipient-ids${qs ? `?${qs}` : ""}`
  );
}

/** Push + in-app to selected charity_owner user ids only (admin/super_admin). */
export async function sendNotificationsToCharityUsers(payload: {
  userIds: string[];
  pushTitle: string;
  pushBody: string;
}) {
  return request<{ success: boolean; users: number; pushTokens: number }>(
    "/api/admin/notifications/send-to-charity-users",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function adminAddSubscription(id: string, tier: "growth" | "institutional") {
  return request<{ success: boolean }>(`/api/admin/subscriptions/${encodeURIComponent(id)}/add`, {
    method: "POST",
    body: JSON.stringify({ tier }),
  });
}

export async function adminRemoveSubscription(id: string) {
  return request<{ success: boolean }>(`/api/admin/subscriptions/${encodeURIComponent(id)}/remove`, {
    method: "POST",
  });
}

export async function adminAddSubscriptionByOrg(orgId: string, tier: "growth" | "institutional") {
  return request<{ success: boolean }>(`/api/admin/subscriptions/org/${encodeURIComponent(orgId)}/add`, {
    method: "POST",
    body: JSON.stringify({ tier }),
  });
}

export async function adminRemoveSubscriptionByOrg(orgId: string) {
  return request<{ success: boolean }>(`/api/admin/subscriptions/org/${encodeURIComponent(orgId)}/remove`, {
    method: "POST",
  });
}

export interface FundReleaseOrgRow {
  org_id: string;
  org_name: string;
  stripe_account_id: string | null;
  payouts_enabled: boolean;
  plan_tier: string;
  pending_cents: number;
  eligible_cents: number;
  total_hold_cents: number;
  next_release_at?: string | null;
}

export interface PayoutRow {
  id: string;
  org_id: string;
  org_name: string | null;
  amount_cents: number;
  donation_count: number;
  status: "pending" | "paid" | "failed";
  error: string | null;
  stripe_transfer_id: string | null;
  created_at: string;
  paid_at: string | null;
}

export async function fetchFundReleaseSummary() {
  return request<{ organizations: FundReleaseOrgRow[]; payouts?: PayoutRow[] }>("/api/admin/fund-release/summary");
}

export async function releaseOrgFunds(orgId: string) {
  return request<{ success: boolean; transfer_id: string; amount_cents: number; donation_count: number }>(
    `/api/admin/fund-release/${encodeURIComponent(orgId)}`,
    { method: "POST" }
  );
}

export interface AdminPaymentMetrics {
  range: string;
  donations: {
    gross_total: number;
    donation_count: number;
    platform_fee_total: number;
    education_total: number;
    education_partner_total: number;
    education_general_total: number;
    to_orgs_before_processor: number;
  };
  subscriptions: {
    total: number;
    payment_count: number;
  };
  ledger: {
    platform: number;
    org: number;
    ecosystem: number;
    endowment: number;
  };
}

export async function fetchPaymentMetrics(range: "all_time" | "last_7d" | "last_30d" | "month" = "all_time") {
  const q = new URLSearchParams();
  q.set("range", range);
  return request<AdminPaymentMetrics>(`/api/admin/payment-metrics?${q.toString()}`);
}

export type GiveblackFinancialPreset = "day" | "week" | "month" | "year" | "custom";

export interface GiveblackFinancialSummary {
  preset: string;
  from: string;
  to: string;
  notes: {
    stripe_fee: string;
    giveblack_platform_fee: string;
    net_to_org_payout_usd: string;
  };
  donations: {
    count: number;
    gross_total: number;
    giveblack_platform_fee: number;
    stripe_fee_estimate: number;
    education_reinvest: number;
    net_to_org_payout_usd: number;
  };
  subscriptions: {
    payment_count: number;
    gross_total: number;
    stripe_fee_estimate: number;
    giveblack_revenue_after_stripe_estimate: number;
  };
  combined: {
    total_collected: number;
    giveblack_platform_fee_donations: number;
    stripe_fee_estimate_total: number;
    education_reinvest_total: number;
  };
  ledger: {
    platform: number;
    org: number;
    ecosystem: number;
    endowment: number;
  };
}

export async function fetchGiveblackFinancialSummary(params: {
  preset?: GiveblackFinancialPreset;
  from?: string;
  to?: string;
}) {
  const q = new URLSearchParams();
  if (params.preset) q.set("preset", params.preset);
  if (params.from) q.set("from", params.from);
  if (params.to) q.set("to", params.to);
  return request<GiveblackFinancialSummary>(`/api/admin/giveblack-financial-summary?${q.toString()}`);
}

export async function adminCancelSubscription(id: string, immediate = false) {
  return request<{ success: boolean }>(`/api/admin/subscriptions/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ immediate }),
  });
}

export async function adminResumeSubscription(id: string) {
  return request<{ success: boolean }>(`/api/admin/subscriptions/${encodeURIComponent(id)}/resume`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function adminChangeSubscriptionTier(id: string, tier: "growth" | "institutional") {
  return request<{ success: boolean }>(`/api/admin/subscriptions/${encodeURIComponent(id)}/change-tier`, {
    method: "POST",
    body: JSON.stringify({ tier }),
  });
}

export async function adminBanSubscription(id: string, cancel_now = true) {
  return request<{ success: boolean }>(`/api/admin/subscriptions/${encodeURIComponent(id)}/ban`, {
    method: "POST",
    body: JSON.stringify({ cancel_now }),
  });
}

export interface EnrichedDonation {
  id: string;
  campaign_id: string | null;
  org_id: string | null;
  user_id: string | null;
  user_email: string | null;
  category_id: string | null;
  amount: string | number;
  currency: string;
  status: string;
  stripe_payment_intent_id: string | null;
  paid_at: string | null;
  created_at: string;
  donor_name: string | null;
  org_name: string | null;
  platform_fee: number;
  net_to_org: number;
  refunded_amount?: number | string | null;
  is_anonymous?: boolean;
}

export async function fetchDonations(params?: {
  page?: number; limit?: number; status?: string; search?: string;
  date_from?: string; date_to?: string;
}) {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.limit) q.set("limit", String(params.limit));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  if (params?.date_from) q.set("date_from", params.date_from);
  if (params?.date_to) q.set("date_to", params.date_to);
  return request<{
    donations: EnrichedDonation[];
    total: number; page: number; limit: number; totalPages: number;
  }>(`/api/admin/donations?${q}`);
}

export async function bulkDeleteDonations(ids: string[], opts?: { force?: boolean }) {
  return request<{
    success: boolean;
    deleted: number;
    deletedIds: string[];
    skipped: Array<{ id: string; reason: string }>;
    notFound: string[];
  }>("/api/admin/donations/bulk-delete", {
    method: "POST",
    body: JSON.stringify({ ids, force: Boolean(opts?.force) }),
  });
}

export interface DemoRankEntry {
  id: string;
  user_id: string;
  amount: string | number;
  donation_count: number;
  note: string | null;
  created_at: string;
  updated_at: string;
  donor_name: string | null;
  donor_email: string | null;
  avatar_url?: string | null;
}

export async function fetchDemoRankDonations(params?: { page?: number; limit?: number; search?: string }) {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.limit) q.set("limit", String(params.limit));
  if (params?.search) q.set("search", params.search);
  return request<{
    entries: DemoRankEntry[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }>(`/api/admin/demo-rank-donations?${q}`);
}

export async function createDemoRankDonation(body: {
  user_id: string;
  amount: number;
  donation_count?: number;
  note?: string | null;
}) {
  return request<{ success: boolean; entry: DemoRankEntry }>("/api/admin/demo-rank-donations", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function updateDemoRankDonation(
  id: string,
  body: { amount?: number; donation_count?: number; note?: string | null }
) {
  return request<{ success: boolean; entry: DemoRankEntry }>(`/api/admin/demo-rank-donations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function deleteDemoRankDonation(id: string) {
  return request<{ success: boolean; id: string }>(`/api/admin/demo-rank-donations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function searchDemoRankDonors(query: string) {
  const q = new URLSearchParams({ q: query });
  return request<{
    users: Array<{ id: string; full_name: string | null; email: string; avatar_url?: string | null }>;
  }>(`/api/admin/demo-rank-donations/donor-search?${q}`);
}

/** Ask Stripe for payment status and mark succeeded donations that were stuck `pending` (missed webhooks / legacy `cs_` ids). */
export async function reconcilePendingDonationsWithStripe() {
  return request<{
    ok: boolean;
    fixed: number;
    repaired_hold?: number;
    checked: number;
    errors: string[];
  }>("/api/admin/reconcile-pending-donations", { method: "POST" });
}

export interface OrganizationFundMetricRow {
  org_id: string;
  raised_from_donations: number;
  on_hold_cents: number;
}

export async function fetchOrganizationFundMetrics() {
  return request<{ metrics: OrganizationFundMetricRow[] }>("/api/admin/organization-fund-metrics");
}

export async function fetchCommunityCampaigns(params?: {
  page?: number; limit?: number; status?: string; verification_status?: string; search?: string;
}) {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.limit) q.set("limit", String(params.limit));
  if (params?.status) q.set("status", params.status);
  if (params?.verification_status) q.set("verification_status", params.verification_status);
  if (params?.search) q.set("search", params.search);
  return request<{ campaigns: Record<string, unknown>[]; total: number }>(`/api/admin/community-campaigns?${q}`);
}

export async function fetchCommunityCampaign(id: string) {
  return request<{
    campaign: Record<string, unknown>;
    updates: Record<string, unknown>[];
    donations: Record<string, unknown>[];
    reports: Record<string, unknown>[];
    creator: Record<string, unknown>;
  }>(`/api/admin/community-campaigns/${id}`);
}

export async function updateCommunityCampaignVerify(id: string, verified: boolean) {
  return request<{ success: boolean }>(`/api/admin/community-campaigns/${id}/verify`, {
    method: "PUT",
    body: JSON.stringify({ verified }),
  });
}

export async function setCommunityCampaignVerification(id: string, verification_status: string) {
  return request<{ success: boolean }>(`/api/admin/community-campaigns/${id}/verify`, {
    method: "PUT",
    body: JSON.stringify({ verification_status }),
  });
}

export async function updateCommunityCampaignStatus(id: string, status: string) {
  return request<{ success: boolean }>(`/api/admin/community-campaigns/${id}/status`, {
    method: "PUT",
    body: JSON.stringify({ status }),
  });
}

export async function updateCommunityReport(id: string, data: { status?: string; admin_notes?: string }) {
  return request<{ success: boolean }>(`/api/admin/community-campaign-reports/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

export async function createCheckout(org_id: string, tier: string) {
  return request<{ url: string; sessionId: string }>("/api/subscriptions/create-checkout", {
    method: "POST",
    body: JSON.stringify({ org_id, tier }),
  });
}

export async function createPortalSession(org_id: string, return_url?: string) {
  return request<{ url: string }>("/api/subscriptions/create-portal-session", {
    method: "POST",
    body: JSON.stringify({ org_id, return_url }),
  });
}

export async function fetchCategories() {
  return request<{
    categories: Array<{
      id: string;
      name: string;
      icon: string;
      color: string;
      count: number;
      image_url?: string | null;
      icon_bg_color?: string | null;
      icon_border_color?: string | null;
    }>;
  }>("/api/admin/categories");
}

export async function createCategory(body: {
  name: string;
  icon?: string;
  color?: string;
  image_url?: string | null;
  icon_bg_color?: string | null;
  icon_border_color?: string | null;
}) {
  return request<{ success: boolean; id: string }>("/api/admin/categories", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function updateCategory(
  id: string,
  body: {
    name?: string;
    icon?: string;
    color?: string;
    image_url?: string | null;
    icon_bg_color?: string | null;
    icon_border_color?: string | null;
  }
) {
  return request<{ success: boolean }>(`/api/admin/categories/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export async function deleteCategory(id: string) {
  return request<{ success: boolean }>(`/api/admin/categories/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function createStaff(body: { email: string; name: string; role: string; permissions?: Record<string, boolean> | null }) {
  return request<{ success: boolean }>("/api/admin/staff", { method: "POST", body: JSON.stringify(body) });
}

export async function updateStaff(
  targetEmail: string,
  body: { name?: string; email?: string; role?: string; permissions?: Record<string, boolean> | null }
) {
  return request<{ success: boolean }>("/api/admin/staff", {
    method: "PUT",
    body: JSON.stringify({ targetEmail, ...body }),
  });
}

export async function deleteStaff(email: string) {
  return request<{ success: boolean }>(`/api/admin/staff?email=${encodeURIComponent(email)}`, { method: "DELETE" });
}

export async function deleteAdminUser(userId: string) {
  return request<{ success: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
}

export async function deleteAdminCampaign(campaignId: string, opts?: { force?: boolean }) {
  const qs = opts?.force ? "?force=1" : "";
  return request<{ success: boolean }>(`/api/admin/campaigns/${encodeURIComponent(campaignId)}${qs}`, { method: "DELETE" });
}

export async function deleteAdminOrganization(orgId: string, opts?: { force?: boolean }) {
  const qs = opts?.force ? "?force=1" : "";
  return request<{ success: boolean }>(`/api/admin/organizations/${encodeURIComponent(orgId)}${qs}`, { method: "DELETE" });
}

export async function approveCharityRequest(id: string, notes: string) {
  return request<{ success: boolean; org_id?: string }>("/api/admin/charity-requests/approve", {
    method: "POST",
    body: JSON.stringify({ id, admin_notes: notes }),
  });
}

export async function rejectCharityRequest(id: string, reason: string) {
  return request<{ success: boolean }>("/api/admin/charity-requests/reject", {
    method: "POST",
    body: JSON.stringify({ id, rejection_reason: reason }),
  });
}

export interface AdminEmailRow {
  id: string;
  email: string;
  created_at: string;
}

export interface AdminEmailsResponse {
  emails: AdminEmailRow[];
  mainAdminEmail: string | null;
}

export async function getAdminEmails(): Promise<AdminEmailsResponse> {
  const res = await request<{ emails: AdminEmailRow[]; mainAdminEmail?: string | null }>("/api/admin/admin-emails");
  return { emails: res.emails || [], mainAdminEmail: res.mainAdminEmail ?? null };
}

export async function addAdminEmail(email: string): Promise<AdminEmailRow[]> {
  const res = await request<{ success: boolean; emails: AdminEmailRow[] }>("/api/admin/admin-emails", {
    method: "POST",
    body: JSON.stringify({ email: email.trim() }),
  });
  return res.emails || [];
}

export async function deleteAdminEmail(email: string): Promise<AdminEmailRow[]> {
  const res = await request<{ success: boolean; emails: AdminEmailRow[] }>(
    `/api/admin/admin-emails/${encodeURIComponent(email)}`,
    { method: "DELETE" }
  );
  return res.emails || [];
}

export async function sendTestAdminEmail(email: string): Promise<void> {
  await request<{ success: boolean; message?: string }>("/api/admin/admin-emails/send-test", {
    method: "POST",
    body: JSON.stringify({ email: email.trim() }),
  });
}

export async function sendTestToAllAdminEmails(): Promise<{ sent: number; failed: number; total: number }> {
  const res = await request<{ success: boolean; sent: number; failed: number; total: number }>(
    "/api/admin/admin-emails/send-test-all",
    { method: "POST" }
  );
  return { sent: res.sent, failed: res.failed, total: res.total };
}

export type OrgInvitationInfo = {
  signupUrl: string;
  loginUrl: string;
};

export async function getOrgInvitationInfo(): Promise<OrgInvitationInfo> {
  return request<OrgInvitationInfo>("/api/admin/org-invitations/info");
}

export async function sendOrgInvitation(input: {
  email: string;
  contactName?: string;
  organizationName?: string;
  personalMessage?: string;
}): Promise<{ success: boolean; message: string; signupUrl: string }> {
  return request<{ success: boolean; message: string; signupUrl: string }>("/api/admin/org-invitations/send", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function invokeFunction<T = unknown>(name: string, body: unknown = {}): Promise<T> {
  const res = await request<{ data: T; error: unknown }>(
    `/api/admin/functions/${encodeURIComponent(name)}`,
    { method: "POST", body: JSON.stringify(body) }
  );
  if (res.error) {
    const msg = typeof res.error === "object" && res.error !== null && "message" in res.error
      ? String((res.error as Record<string, unknown>).message)
      : String(res.error);
    throw new Error(msg);
  }
  return res.data;
}

export interface AdminTopDonorRow {
  id: string;
  email: string | null;
  name: string;
  first_name: string;
  last_name: string;
  avatar_url: string | null;
  total_amount_cents: number;
  donation_count: number;
}

/** Leaderboard from donor_stats (registered accounts); includes email for admin drill-down. */
export async function fetchTopDonorsAdmin(limit = 20) {
  return request<{ donors: AdminTopDonorRow[] }>(`/api/admin/donors/top?limit=${limit}`);
}

/**
 * Upload a file to the API and return its public URL.
 *
 * `kind` maps to the upload folder on R2:
 *   "org-logo"         → profiles/org/
 *   "org-cover"        → profiles/org-cover/
 *   "campaign-cover"   → campaigns/cover/
 *   "campaign-gallery" → campaigns/gallery/
 *   "category-icon"    → categories/
 *   "misc"             → misc/ (default)
 */
export async function uploadFile(file: File, kind = "misc"): Promise<string> {
  const token = getApiToken();
  const formData = new FormData();
  formData.append("file", file);
  formData.append("folder", kind);
  const res = await fetch(`${getApiBaseUrl()}/api/admin/storage/upload?kind=${encodeURIComponent(kind)}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!res.ok) throw new Error("Upload failed");
  const result = await res.json() as { data?: { publicUrl?: string; path?: string } };
  return result.data?.publicUrl || result.data?.path || "";
}

interface ConnectStatus { connected: boolean; accountId: string | null; charges_enabled?: boolean; payouts_enabled?: boolean; details_submitted?: boolean }
interface ConnectCreate { url: string; accountId: string }

export async function checkConnectStatus(orgId: string): Promise<ConnectStatus> {
  return invokeFunction<ConnectStatus>("check-connect-status", { orgId });
}

export async function createConnectAccount(orgId: string): Promise<ConnectCreate> {
  return invokeFunction<ConnectCreate>("create-connect-account", { orgId });
}
