import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import { DEFAULT_FEATURES } from "@/modules/ee/license-check/lib/license-config";
import type { TOrganizationEntitlementsContext } from "@/modules/entitlements/lib/types";

export const license = { active: true, datasets: true, topics: true };
export const topicEntitlements = async (
  organizationId: string
): Promise<TOrganizationEntitlementsContext> => ({
  organizationId,
  source: "cloud_stripe",
  features: [
    CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.RBAC,
    ...(license.datasets ? [CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FEEDBACK_DIRECTORIES] : []),
    ...(license.topics ? [CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.TOPIC_LABELING] : []),
  ],
  limits: { workspaces: null, monthlyResponses: null, monthlyWorkflowRuns: null },
  licenseActive: license.active,
  licenseStatus: license.active ? "active" : "invalid_license",
  licenseFeatures: { ...DEFAULT_FEATURES, feedbackDirectories: license.datasets, accessControl: true },
  licensePlan: null,
  stripeCustomerId: "synthetic-topic-customer",
  subscriptionStatus: "active",
  usageCycleAnchor: null,
});
export const topicEnterpriseLicense = async () => ({
  active: license.active,
  status: "active",
  features: { feedbackDirectories: license.datasets, accessControl: true },
});

export const cleanups: (() => Promise<void>)[] = [];
beforeEach(async () => {
  license.active = true;
  license.datasets = true;
  license.topics = true;
  await resetDb();
  await (await import("@/integration/authzed")).synchronizeAuthzedIntegrationFixture();
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await resetDb();
  await (await import("@/integration/authzed")).synchronizeAuthzedIntegrationFixture();
});

export const fixture = async () => {
  const organization = await prisma.organization.create({
    data: { name: "Public Topic tree", isAISmartToolsEnabled: true },
  });
  const user = await prisma.user.create({
    data: { name: "Dataset owner", email: `topics-${organization.id}@example.com` },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: user.id, role: "owner", accepted: true },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Product feedback" },
  });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: organization.id, name: "Original answers" },
  });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { feedbackDirectoryId: dataset.id, workspaceId: workspace.id },
  });
  await (await import("@/integration/authzed")).synchronizeAuthzedIntegrationFixture();
  return {
    organization,
    user,
    workspace,
    dataset,
    params: {
      authentication: { user: { id: user.id }, expires: "2099-01-01T00:00:00.000Z" },
      workspaceId: workspace.id,
      datasetId: dataset.id,
      recordId: randomUUID(),
      requestId: "native-topic-tree",
      instance: "/api/v3/taxonomy/assignments/record",
    },
  };
};
