import { env } from "@/lib/env";
import { createStripeClient } from "@/modules/ee/billing/lib/stripe-client";

export const getStripeClient = () => {
  if (!env.STRIPE_SECRET_KEY) {
    throw new Error("Stripe is not enabled; STRIPE_SECRET_KEY is not set.");
  }

  return createStripeClient(env.STRIPE_SECRET_KEY);
};

export const getStripeWebhookSecret = () => {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    throw new Error("Stripe webhook is not enabled; STRIPE_WEBHOOK_SECRET is not set.");
  }

  return env.STRIPE_WEBHOOK_SECRET;
};
