import { env } from "../config/env.js";
import { getStripe } from "../services/stripe.js";

/** Core methods always enabled on the donation PMC (Apple/Google Pay ride on card). */
const CORE_METHODS_ON = {
  card: { display_preference: { preference: "on" as const } },
  cashapp: { display_preference: { preference: "on" as const } },
  us_bank_account: { display_preference: { preference: "on" as const } },
};

let cachedPmcId: string | null = null;

/**
 * Resolves the Stripe Payment Method Configuration for donations.
 * Uses dynamic payment methods (affirm, klarna, etc.) from the PMC while keeping
 * card, Cash App, and US bank always on.
 */
export async function getDonationPaymentMethodConfigurationId(): Promise<string | null> {
  const fromEnv = env.STRIPE_PAYMENT_METHOD_CONFIGURATION?.trim();
  if (fromEnv) return fromEnv;
  if (cachedPmcId) return cachedPmcId;
  if (!env.STRIPE_SECRET_KEY) return null;

  try {
    const stripe = getStripe();
    const list = await stripe.paymentMethodConfigurations.list({ limit: 100 });
    const pmc =
      list.data.find((c) => c.active && c.is_default) ??
      list.data.find((c) => c.active && c.name?.toLowerCase().includes("default")) ??
      list.data.find((c) => c.active);

    if (!pmc?.id) return null;

    try {
      await stripe.paymentMethodConfigurations.update(pmc.id, CORE_METHODS_ON);
    } catch (err) {
      console.warn("[stripe-pmc] Could not ensure core payment methods on configuration:", err);
    }

    cachedPmcId = pmc.id;
    return cachedPmcId;
  } catch (err) {
    console.warn("[stripe-pmc] Could not resolve payment method configuration:", err);
    return null;
  }
}
