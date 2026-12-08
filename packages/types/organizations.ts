import { z } from "zod";
import { ZStorageUrl, isValidIanaTimeZone } from "./common";

export const ZCloudBillingPlan = z.enum(["hobby", "pro", "scale", "custom", "unknown"]);
export type TCloudBillingPlan = z.infer<typeof ZCloudBillingPlan>;
export const ZCloudBillingInterval = z.enum(["monthly", "yearly"]);
export type TCloudBillingInterval = z.infer<typeof ZCloudBillingInterval>;
export const ZOrganizationStripeSubscriptionStatus = z.enum([
  "trialing",
  "active",
  "past_due",
  "unpaid",
  "paused",
  "canceled",
  "incomplete",
  "incomplete_expired",
]);
export type TOrganizationStripeSubscriptionStatus = z.infer<typeof ZOrganizationStripeSubscriptionStatus>;

export const ZOrganizationStripePendingChange = z.object({
  type: z.literal("plan_change"),
  targetPlan: z.enum(["hobby", "pro", "scale"]),
  targetInterval: ZCloudBillingInterval.nullable(),
  effectiveAt: z.string(),
});
export type TOrganizationStripePendingChange = z.infer<typeof ZOrganizationStripePendingChange>;

export const ZOrganizationStripeBilling = z.object({
  plan: ZCloudBillingPlan.optional(),
  interval: ZCloudBillingInterval.nullable().optional(),
  subscriptionStatus: ZOrganizationStripeSubscriptionStatus.nullable().optional(),
  subscriptionId: z.string().nullable().optional(),
  hasPaymentMethod: z.boolean().optional(),
  features: z.array(z.string()).optional(),
  lastStripeEventCreatedAt: z.string().nullable().optional(),
  lastSyncedAt: z.string().nullable().optional(),
  lastSyncedEventId: z.string().nullable().optional(),
  trialStart: z.string().nullable().optional(),
  trialEnd: z.string().nullable().optional(),
  // The trial cancels at its exact end on Stripe, so it ends on Hobby without a charge (ENG-4035).
  trialEndsOnHobby: z.boolean().optional(),
  pendingChange: ZOrganizationStripePendingChange.nullable().optional(),
  paymentAttemptError: z
    .object({
      type: z.enum(["requires_action", "failed_invoice"]),
      paymentIntentId: z.string(),
      message: z.string(),
      createdAt: z.string(),
    })
    .nullable()
    .optional(),
  // The newest setup-mode Checkout session whose upgrade was fulfilled: that session and older ones are
  // not fulfilled again (ENG-7090). `createdAt` is the session's Stripe creation time.
  fulfilledSetupCheckout: z
    .object({
      sessionId: z.string(),
      createdAt: z.string(),
    })
    .nullable()
    .optional(),
});
export type TOrganizationStripeBilling = z.infer<typeof ZOrganizationStripeBilling>;

// responses / workflowRuns can be null to support the unlimited plan. workflowRuns is optional (not
// yet present on billing rows written before workflows became metered, ENG-1936); consumers treat an
// absent value as "not metered" (null). Kept optional rather than defaulted so the field stays
// absent from the inferred type unless explicitly set, avoiding churn across every limits literal.
export const ZOrganizationBillingPlanLimits = z.object({
  workspaces: z.number().nullable(),
  monthly: z.object({
    responses: z.number().nullable(),
    workflowRuns: z.number().nullable().optional(),
  }),
});

export type TOrganizationBillingPlanLimits = z.infer<typeof ZOrganizationBillingPlanLimits>;

export const ZOrganizationBilling = z.object({
  stripeCustomerId: z.string().nullable(),
  limits: ZOrganizationBillingPlanLimits.default({
    workspaces: 3,
    monthly: {
      responses: 1500,
      workflowRuns: null,
    },
  }),
  usageCycleAnchor: z.date().nullable(),
  stripe: ZOrganizationStripeBilling.optional(),
});

export type TOrganizationBilling = z.infer<typeof ZOrganizationBilling>;

export const ZOrganizationWhitelabel = z.object({
  logoUrl: ZStorageUrl.nullable(),
  faviconUrl: ZStorageUrl.nullish(),
  // The organization removed its email logo: emails show none. Absent means the Formbricks logo
  // stands in whenever `logoUrl` is empty.
  hideLogo: z.boolean().nullish(),
});

export type TOrganizationWhitelabel = z.infer<typeof ZOrganizationWhitelabel>;

export const ZOrganization = z.object({
  id: z.cuid2(),
  createdAt: z.date(),
  updatedAt: z.date(),
  name: z
    .string({
      error: "Organization name is required",
    })
    .trim()
    .min(1, {
      error: "Organization name must be at least 1 character long",
    }),
  whitelabel: ZOrganizationWhitelabel.optional(),
  billing: ZOrganizationBilling,
  isAISmartToolsEnabled: z.boolean().prefault(false),
  displayTimeZone: z
    .string()
    .refine(isValidIanaTimeZone, {
      error: "Must be a valid IANA time zone",
    })
    .nullable()
    .optional(),
});

export const ZOrganizationCreateInput = z.object({
  id: z.cuid2().optional(),
  name: z.string(),
});

export type TOrganizationCreateInput = z.infer<typeof ZOrganizationCreateInput>;

export const ZOrganizationUpdateInput = z.object({
  name: z.string(),
  whitelabel: ZOrganizationWhitelabel.optional(),
  billing: ZOrganizationBilling.optional(),
  isAISmartToolsEnabled: z.boolean().optional(),
  displayTimeZone: z
    .string()
    .refine(isValidIanaTimeZone, {
      error: "Must be a valid IANA time zone",
    })
    .nullable()
    .optional(),
});

export type TOrganizationUpdateInput = z.infer<typeof ZOrganizationUpdateInput>;

export type TOrganization = z.infer<typeof ZOrganization>;
