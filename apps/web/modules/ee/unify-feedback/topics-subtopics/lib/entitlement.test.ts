import { beforeEach, expect, test, vi } from "vitest";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import type { TOrganizationEntitlementsContext } from "@/modules/entitlements/lib/types";
import { getIsTopicLabelingEnabled } from "./entitlement";

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: true,
}));
// Entitlement data is the external billing/license boundary. The real recognition, license guard
// and combined feature rule run unchanged.
vi.mock("@/modules/entitlements/lib/provider", () => ({ getOrganizationEntitlementsContext: vi.fn() }));

const context: TOrganizationEntitlementsContext = {
  organizationId: "synthetic-organization",
  source: "cloud_stripe",
  features: [],
  limits: { workspaces: null, monthlyResponses: null, monthlyWorkflowRuns: null },
  licenseActive: false,
  licenseStatus: "no-license",
  licenseFeatures: null,
  licensePlan: null,
  stripeCustomerId: "synthetic-customer",
  subscriptionStatus: "active",
  usageCycleAnchor: null,
};

beforeEach(() => vi.clearAllMocks());

test.each([
  { features: [], allowed: false },
  { features: [CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FEEDBACK_DIRECTORIES], allowed: false },
  { features: [CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.TOPIC_LABELING], allowed: false },
  {
    features: [
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FEEDBACK_DIRECTORIES,
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.TOPIC_LABELING,
    ],
    allowed: true,
  },
])(
  "Cloud requires both the Datasets entitlement and the Topic labeling add-on: $features",
  async ({ features, allowed }) => {
    vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({ ...context, features });
    expect(await getIsTopicLabelingEnabled(context.organizationId)).toBe(allowed);
  }
);

test("an unusable Cloud license cannot be overridden by billing entitlements", async () => {
  vi.mocked(getOrganizationEntitlementsContext).mockResolvedValue({
    ...context,
    licenseStatus: "expired",
    licenseActive: false,
    features: [
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FEEDBACK_DIRECTORIES,
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.TOPIC_LABELING,
    ],
  });
  expect(await getIsTopicLabelingEnabled(context.organizationId)).toBe(false);
});
