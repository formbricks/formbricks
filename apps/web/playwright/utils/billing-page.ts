import { type Page } from "@playwright/test";
import Stripe from "stripe";
import { test } from "../lib/fixtures";

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;
const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;

/** The billing page renders the Stripe catalog, so without a sandbox key it cannot render at all. */
export const requireStripeSandbox = (): Stripe => {
  if (stripe) return stripe;
  const message = "STRIPE_SECRET_KEY is not set: the billing page needs the Stripe sandbox catalog.";
  if (process.env.CI)
    throw new Error(`${message} CI must pass the sandbox key to the Cloud server and tests.`);
  test.skip(true, message);
  throw new Error(message);
};

export const billingPath = (organizationId: string) => `/organizations/${organizationId}/settings/billing`;

/** A plan card on the billing page: the innermost element holding both its heading and its button. */
export const planCard = (page: Page, plan: string) =>
  page
    .locator("div")
    .filter({ has: page.getByRole("heading", { level: 3, name: plan, exact: true }) })
    .filter({ has: page.getByRole("button") })
    .last();
