import { createId } from "@paralleldrive/cuid2";
import { type Page } from "@playwright/test";
import Stripe from "stripe";
import { prisma } from "@formbricks/database";
import type {
  TOrganizationBillingPlanLimits,
  TOrganizationStripeBilling,
} from "@formbricks/types/organizations";
import { test } from "../lib/fixtures";

/**
 * Billing on Formbricks Cloud (ENG-7526). Runs only in the `chromium-cloud` project, against a server
 * started with IS_FORMBRICKS_CLOUD=1: on a self-hosted server the billing page is a 404 and paywalls read
 * the licence, not the plan.
 *
 * Plan state is seeded on `OrganizationBilling` through Prisma, never driven through Stripe: a fresh
 * `stripe.lastSyncedAt` keeps the read-through sync from replacing it with what Stripe knows, and each
 * test builds new organizations, so nothing is cached for them yet. Stripe is called for two things only:
 * the price catalog the billing page renders, and the Checkout Session the upgrade starts. The sandbox
 * is the one staging uses, so the upgrade stops at the hand-off to Checkout and never completes a
 * payment: a completed checkout for an organization staging doesn't know makes staging's webhook fail.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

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

const defaultLimits: TOrganizationBillingPlanLimits = {
  workspaces: 3,
  monthly: { responses: 2000, workflowRuns: null },
};

/** Pro of the catalog on sale (Q4_26); Scale and a Pro without a catalog are legacy plans (ENG-7848). */
export const paidStripeState = (
  plan: "pro" | "scale",
  extra: Partial<TOrganizationStripeBilling> = {}
): TOrganizationStripeBilling => ({
  plan,
  ...(plan === "pro" ? { catalog: "Q4_26" as const } : {}),
  interval: "monthly",
  subscriptionStatus: "active",
  subscriptionId: `sub_e2e_${createId()}`,
  hasPaymentMethod: true,
  features: ["dashboards", "bulk-invite", "follow-ups", "custom-links-in-surveys", "custom-redirect-url"],
  lastSyncedAt: new Date().toISOString(),
  ...extra,
});

export const hobbyStripeState = (): TOrganizationStripeBilling => ({
  plan: "hobby",
  features: [],
  lastSyncedAt: new Date().toISOString(),
});

export const trialStripeState = (
  daysLeft: number,
  plan: "pro" | "scale" = "pro"
): TOrganizationStripeBilling =>
  paidStripeState(plan, {
    subscriptionStatus: "trialing",
    hasPaymentMethod: false,
    trialStart: new Date(Date.now() - DAY_MS).toISOString(),
    // A minute short of whole days, so the page's ceil() shows exactly `daysLeft` however long the test runs.
    trialEnd: new Date(Date.now() + daysLeft * DAY_MS - 60_000).toISOString(),
  });

/**
 * An organization the user owns, with one workspace and the given billing row. Created before the user
 * signs in, so `login` waits for its memberships to reach SpiceDB.
 */
export const createCloudOrganization = async ({
  userId,
  name,
  stripeCustomerId = `cus_e2e_${createId()}`,
  stripeState,
  limits = defaultLimits,
}: {
  userId: string;
  name: string;
  stripeCustomerId?: string;
  stripeState: TOrganizationStripeBilling;
  limits?: TOrganizationBillingPlanLimits;
}): Promise<{ organizationId: string; workspaceId: string }> => {
  const organization = await prisma.organization.create({
    data: {
      name,
      billing: {
        create: {
          stripeCustomerId,
          limits,
          stripe: stripeState,
          // A day back, so responses seeded now fall inside the current usage cycle.
          usageCycleAnchor: new Date(Date.now() - DAY_MS),
        },
      },
      memberships: { create: { userId, role: "owner", accepted: true } },
      workspaces: { create: { name: `${name} workspace` } },
    },
    select: { id: true, workspaces: { select: { id: true } } },
  });
  return { organizationId: organization.id, workspaceId: organization.workspaces[0].id };
};

export const billingPath = (organizationId: string) => `/organizations/${organizationId}/settings/billing`;

/** A plan card on the billing page: the innermost element holding both its heading and its button. */
export const planCard = (page: Page, plan: string) =>
  page
    .locator("div")
    .filter({ has: page.getByRole("heading", { level: 3, name: plan, exact: true }) })
    .filter({ has: page.getByRole("button") })
    .last();
