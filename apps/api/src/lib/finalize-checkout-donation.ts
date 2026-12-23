import type Stripe from "stripe";
import { db } from "./db.js";
import { stripeId } from "./stripe-ids.js";
import { applyDonationFromSucceededPaymentIntent, type DonationSuccessLogger } from "./apply-donation-success.js";

export type FinalizeCheckoutDonationErrorCode =
  | "SESSION_NOT_FOUND"
  | "NOT_PAID"
  | "NO_PAYMENT_INTENT"
  | "PI_NOT_FOUND"
  | "WALLET_TOPUP"
  | "DB";

export class FinalizeCheckoutDonationError extends Error {
  readonly code: FinalizeCheckoutDonationErrorCode;
  readonly paymentStatus?: string;

  constructor(
    code: FinalizeCheckoutDonationErrorCode,
    message: string,
    opts?: { paymentStatus?: string }
  ) {
    super(message);
    this.name = "FinalizeCheckoutDonationError";
    this.code = code;
    this.paymentStatus = opts?.paymentStatus;
  }
}

/**
 * Shared Checkout success finalization: map `cs_` → `pi_`, apply donation success path, commit.
 */
export async function finalizeDonationFromCheckoutSession(
  stripe: Stripe,
  sessionId: string,
  logger?: DonationSuccessLogger
): Promise<{ paymentIntentId: string; piStatus?: string }> {
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch {
    throw new FinalizeCheckoutDonationError("SESSION_NOT_FOUND", "Invalid or expired checkout session");
  }

  if (session.payment_status !== "paid") {
    throw new FinalizeCheckoutDonationError("NOT_PAID", "Payment not completed yet", {
      paymentStatus: String(session.payment_status || ""),
    });
  }

  const piId = stripeId(session.payment_intent as string | { id?: string } | null);
  if (!piId) {
    throw new FinalizeCheckoutDonationError("NO_PAYMENT_INTENT", "No payment intent for this session");
  }

  let piObj: Stripe.PaymentIntent;
  try {
    piObj = await stripe.paymentIntents.retrieve(piId);
  } catch {
    throw new FinalizeCheckoutDonationError("PI_NOT_FOUND", "Could not load payment intent");
  }

  const md = (piObj.metadata || {}) as Record<string, string>;
  if (md.type === "wallet_topup") {
    throw new FinalizeCheckoutDonationError("WALLET_TOPUP", "Not a donation");
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `update donations set stripe_payment_intent_id = $1
       where stripe_payment_intent_id = $2 and status = 'pending'`,
      [piId, sessionId]
    );
    await applyDonationFromSucceededPaymentIntent(client, piObj as unknown as Record<string, unknown>, logger);
    await client.query("COMMIT");
  } catch (e: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    logger?.error({ err: e }, "finalizeDonationFromCheckoutSession");
    throw new FinalizeCheckoutDonationError("DB", e instanceof Error ? e.message : "Finalize failed");
  } finally {
    client.release();
  }

  return { paymentIntentId: piId, piStatus: piObj.status };
}
