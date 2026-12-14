import { z } from "zod";
import type { Organization, OrganizationBilling } from "../src/prisma";

export const ZOrganizationWhiteLabel = z.object({
  logoUrl: z.string().nullable(),
});

export const ZOrganizationBilling = z.object({
  organizationId: z.cuid2(),
  stripeCustomerId: z.string().nullable(),
  limits: z
    .object({
      workspaces: z.number().nullable(),
      monthly: z.object({
        responses: z.number().nullable(),
      }),
    })
    .prefault({
      workspaces: 3,
      monthly: {
        responses: 1500,
      },
    }),
  usageCycleAnchor: z.coerce.date().nullable(),
  stripe: z
    .object({
      plan: z.enum(["hobby", "pro", "scale", "custom", "unknown"]).optional(),
      interval: z.enum(["monthly", "yearly"]).nullable().optional(),
      subscriptionStatus: z
        .enum([
          "trialing",
          "active",
          "past_due",
          "unpaid",
          "paused",
          "canceled",
          "incomplete",
          "incomplete_expired",
        ])
        .nullable()
        .optional(),
      subscriptionId: z.string().nullable().optional(),
      hasPaymentMethod: z.boolean().optional(),
      features: z.array(z.string()).optional(),
      lastStripeEventCreatedAt: z.string().nullable().optional(),
      lastSyncedAt: z.string().nullable().optional(),
      lastSyncedEventId: z.string().nullable().optional(),
      trialStart: z.string().nullable().optional(),
      trialEnd: z.string().nullable().optional(),
      trialEndsOnHobby: z.boolean().optional(),
      pendingChange: z
        .object({
          type: z.literal("plan_change"),
          targetPlan: z.enum(["hobby", "pro", "scale"]),
          targetInterval: z.enum(["monthly", "yearly"]).nullable(),
          effectiveAt: z.string(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .prefault(null),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
}) satisfies z.ZodType<OrganizationBilling>;

export const ZOrganization = z.object({
  id: z.cuid2(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  name: z.string(),
  whitelabel: ZOrganizationWhiteLabel,
  isAISmartToolsEnabled: z.boolean().default(false),
  displayTimeZone: z.string().nullable(),
  /** The Organization default kit (ADR-0067); null when there is none. */
  defaultBrandKitId: z.string().nullable(),
  /** Whether link and in-app surveys show the "Powered by Formbricks" badge. */
  linkSurveyBranding: z.boolean().default(true),
  inAppSurveyBranding: z.boolean().default(true),
  /** Whether respondent emails print "This email was sent via Formbricks" (ADR 0098). */
  emailBranding: z.boolean().default(true),
}) satisfies z.ZodType<Organization>;
