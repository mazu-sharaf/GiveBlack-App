import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL ||= "postgres://unused:unused@127.0.0.1:1/unused";
process.env.JWT_ACCESS_SECRET = "test-jwt-access-secret-at-least-32-characters";
process.env.JWT_REFRESH_SECRET = "test-jwt-refresh-secret-at-least-32-characters";
process.env.STRIPE_PRICE_GROWTH = "price_growth";
process.env.STRIPE_PRICE_INSTITUTIONAL = "price_inst";

const sync = await import("../src/lib/org-subscription-sync.js");
const sub = (over: Record<string, unknown> = {}) => ({
  id: "sub_1",
  status: "active",
  metadata: { org_id: "org_1", tier: "growth" },
  items: { data: [{ price: { id: "price_growth" }, current_period_start: 1000, current_period_end: 2000 }] },
  ...over,
});

test("invoice subscription id is read from the new and the old Stripe location", () => {
  const current = { parent: { subscription_details: { subscription: "sub_new", metadata: { org_id: "org_1" } } } };
  assert.equal(sync.subscriptionIdFromInvoice(current), "sub_new");
  assert.equal(sync.orgIdFromInvoice(current), "org_1");
  assert.equal(sync.subscriptionIdFromInvoice({ subscription: "sub_old" }), "sub_old");
  assert.equal(sync.subscriptionIdFromInvoice({}), null);
});

test("only an open invoice gives a payment secret", () => {
  const secret = { client_secret: "cs_1" };
  assert.equal(sync.invoiceClientSecret({ status: "open", confirmation_secret: secret }), "cs_1");
  assert.equal(sync.invoiceClientSecret({ status: "paid", confirmation_secret: secret }), null);
});

test("billing period comes from the subscription item", () => {
  assert.equal(sync.subscriptionPeriod(sub()).end, new Date(2000 * 1000).toISOString());
});

test("the billed price decides the plan, not the label", () => {
  assert.equal(sync.tierFromSubscription(sub({ items: { data: [{ price: { id: "price_inst" } }] } })), "institutional");
});

test("a trial unlocks the plan only after a card is saved", () => {
  const waiting = sub({ status: "trialing", pending_setup_intent: { status: "requires_payment_method" }, latest_invoice: { status: "paid" } });
  assert.deepEqual([sync.resolveSubscriptionState(waiting).tier, sync.resolveSubscriptionState(waiting).status], ["free", "incomplete"]);
  assert.equal(sync.resolveSubscriptionState(sub({ status: "trialing", pending_setup_intent: null })).tier, "growth");
});

test("a failed renewal pauses the plan and a scheduled cancellation keeps it", () => {
  assert.equal(sync.resolveSubscriptionState(sub({ status: "past_due" })).tier, "free");
  const scheduled = sync.resolveSubscriptionState(sub({ cancel_at_period_end: true, canceled_at: 1500 }));
  assert.deepEqual([scheduled.tier, scheduled.canceledAt], ["growth", null]);
});
