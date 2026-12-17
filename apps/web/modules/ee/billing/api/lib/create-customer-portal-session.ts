import { getStripeClient } from "./stripe-client";

export const createCustomerPortalSession = async (stripeCustomerId: string, returnUrl: string) => {
  const stripe = getStripeClient();

  const session = await stripe.billingPortal.sessions.create({
    customer: stripeCustomerId,
    return_url: returnUrl,
  });
  return session.url;
};
