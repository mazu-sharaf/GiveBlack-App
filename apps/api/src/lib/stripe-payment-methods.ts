import { getDonationPaymentMethodConfigurationId } from "./stripe-payment-method-config.js";

const US_BANK_OPTIONS = {
  us_bank_account: {
    financial_connections: {
      permissions: ["payment_method"],
    },
    verification_method: "automatic",
  },
};

/** Card-only for org subscriptions and off-session autopay (no wallets, bank, or Cash App). */
export function stripeSubscriptionCheckoutPaymentFields(): Record<string, unknown> {
  return { payment_method_types: ["card"] };
}

export function stripeSubscriptionPaymentIntentFields(): Record<string, unknown> {
  return { payment_method_types: ["card"] };
}

/** Apply when creating/updating Stripe Subscriptions so renewal invoices stay card-only. */
export function stripeSubscriptionPaymentSettings(): {
  payment_settings: { save_default_payment_method: "on_subscription"; payment_method_types: ["card"] };
} {
  return {
    payment_settings: {
      save_default_payment_method: "on_subscription",
      payment_method_types: ["card"],
    },
  };
}

/**
 * Hosted Checkout (web donate, iOS browser checkout).
 * Uses dynamic payment methods via payment_method_configuration — do not pass
 * payment_method_types or automatic_payment_methods (Stripe API 2023-08-16+).
 */
export async function stripeCheckoutPaymentFields(): Promise<Record<string, unknown>> {
  const fields: Record<string, unknown> = {
    payment_method_options: US_BANK_OPTIONS,
  };
  const pmcId = await getDonationPaymentMethodConfigurationId();
  if (pmcId) fields.payment_method_configuration = pmcId;
  return fields;
}

/**
 * PaymentIntents / SetupIntents (native Payment Sheet).
 * automatic_payment_methods + PMC: always show core methods and surface others when eligible.
 */
export async function stripePaymentIntentPaymentFields(): Promise<Record<string, unknown>> {
  const fields: Record<string, unknown> = {
    automatic_payment_methods: { enabled: true, allow_redirects: "always" },
    payment_method_options: US_BANK_OPTIONS,
  };
  const pmcId = await getDonationPaymentMethodConfigurationId();
  if (pmcId) fields.payment_method_configuration = pmcId;
  return fields;
}
