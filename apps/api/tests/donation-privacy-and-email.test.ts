import test from "node:test";
import assert from "node:assert/strict";

// Dummy settings: these tests never open a database or network connection.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/test";
process.env.JWT_ACCESS_SECRET ??= "test-access-secret-that-is-long-enough-1234";
process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-that-is-long-enough-1234";

const { donationInsertFromMetadata, donationInsertSql, donationInsertValues } = await import("../src/lib/donation-checkout.js");
const { escapeEmailHtml, emailLayout, ctaButton } = await import("../src/services/email-template.js");
const { htmlToPlainText } = await import("../src/services/ses.js");

const row = {
  orgId: "org", campaignId: null, userId: "u1", donorEmail: "a@b.co", donorName: "Ada", amount: 100, currency: "usd",
  status: "pending", stripePaymentIntentId: "pi_1", reinvestOptIn: true, endowmentOptIn: true,
  prepared: { partnerId: null, participantId: null, slices: { fund_slice_net_cents: 0, fund_code_org_id: null, net_amount_cents: 9100 } },
};

function sqlShape() {
  const sql = donationInsertSql();
  const columns = sql.slice(sql.indexOf("(") + 1, sql.indexOf(")")).split(",").map((c) => c.trim());
  const placeholders = new Set(sql.match(/\$\d+/g));
  return { columns, placeholders };
}

test("anonymous choice is stored in the is_anonymous column", () => {
  const { columns, placeholders } = sqlShape();
  const at = columns.indexOf("is_anonymous");
  assert.ok(at >= 0);
  const anon = donationInsertValues({ ...row, isAnonymous: true } as never, 5, 1);
  assert.equal(anon.length, columns.length);
  assert.equal(placeholders.size, columns.length);
  assert.equal(anon[at], true);
  assert.equal(donationInsertValues(row as never, 5, 1)[at], false);
});

test("webhook fallback keeps the anonymous choice", () => {
  const { columns } = sqlShape();
  const at = columns.indexOf("is_anonymous");
  const opts = { orgId: "org", campaignId: null, userId: null, donorEmail: null, donorName: null, amount: 5, currency: "usd", stripePaymentIntentId: "pi_2" };
  const anon = donationInsertFromMetadata({ isAnonymous: "true" }, opts);
  assert.equal(anon.length, columns.length);
  assert.equal(anon[at], true);
  assert.equal(donationInsertFromMetadata({}, opts)[at], false);
});

test("email text is escaped and has a readable plain-text version", () => {
  assert.equal(escapeEmailHtml(`<b>"A&B"</b>`), "&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;");
  const text = htmlToPlainText(emailLayout(`<h2>Hello ${escapeEmailHtml("A & <B>")}</h2><p>Thanks</p>${ctaButton("https://giveblackapp.com/x", "Open")}`));
  assert.match(text, /Hello A & <B>/);
  assert.match(text, /Open: https:\/\/giveblackapp\.com\/x/);
  assert.doesNotMatch(text, /background-color|<table|@media/);
});
