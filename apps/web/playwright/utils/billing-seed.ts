import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import type {
  TOrganizationBillingPlanLimits,
  TOrganizationStripeBilling,
} from "@formbricks/types/organizations";

export const DAY_MS = 24 * 60 * 60 * 1000;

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
