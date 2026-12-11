import { z } from "zod";
import { ZStorageUrl, isValidIanaTimeZone } from "./common";

// "free" and "pro" are the plans of the current catalog when `catalog` says so; "hobby", "scale" and a Pro
// without a catalog are legacy plans (GLOSSARY "Legacy plan"). Hobby reads as Free.
export const ZCloudBillingPlan = z.enum(["free", "hobby", "pro", "scale", "custom", "unknown"]);
export type TCloudBillingPlan = z.infer<typeof ZCloudBillingPlan>;
// The Stripe catalog the plan was bought from. Only the current one is sold; a plan from no catalog (or one
// synced before catalogs existed) is a legacy plan.
export const ZCloudBillingCatalog = z.enum(["Q4_26"]);
export type TCloudBillingCatalog = z.infer<typeof ZCloudBillingCatalog>;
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
  targetPlan: z.enum(["free", "hobby", "pro", "scale"]),
  targetInterval: ZCloudBillingInterval.nullable(),
  effectiveAt: z.string(),
});
export type TOrganizationStripePendingChange = z.infer<typeof ZOrganizationStripePendingChange>;

// Extra workspaces bought on Cloud Pro (ENG-7576): the quantity of the `workspaces` item on the subscription,
// and a lower quantity scheduled for the next renewal, if any. The workspace limit already includes them.
export const ZOrganizationStripeExtraWorkspaces = z.object({
  quantity: z.number().int().min(0),
  scheduledQuantity: z.number().int().min(0).nullable(),
  scheduledAt: z.string().nullable(),
});
export type TOrganizationStripeExtraWorkspaces = z.infer<typeof ZOrganizationStripeExtraWorkspaces>;

export const ZOrganizationStripeBilling = z.object({
  plan: ZCloudBillingPlan.optional(),
  catalog: ZCloudBillingCatalog.nullable().optional(),
  interval: ZCloudBillingInterval.nullable().optional(),
  subscriptionStatus: ZOrganizationStripeSubscriptionStatus.nullable().optional(),
  subscriptionId: z.string().nullable().optional(),
  // The subscription's currency (lowercase ISO code): a legacy plan billed in EUR can't move onto the USD
  // catalog by an item swap or schedule, so the Billing page shows such a switch as immediate.
  currency: z.string().nullable().optional(),
  hasPaymentMethod: z.boolean().optional(),
  features: z.array(z.string()).optional(),
  lastStripeEventCreatedAt: z.string().nullable().optional(),
  lastSyncedAt: z.string().nullable().optional(),
  lastSyncedEventId: z.string().nullable().optional(),
  trialStart: z.string().nullable().optional(),
  trialEnd: z.string().nullable().optional(),
  // The trial cancels at its exact end on Stripe, so it ends on Free without a charge (ENG-4035).
  trialEndsOnHobby: z.boolean().optional(),
  pendingChange: ZOrganizationStripePendingChange.nullable().optional(),
  extraWorkspaces: ZOrganizationStripeExtraWorkspaces.optional(),
  paymentAttemptError: z
    .object({
      type: z.enum(["requires_action", "failed_invoice"]),
      paymentIntentId: z.string(),
      message: z.string(),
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
