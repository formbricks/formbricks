import { z } from "zod";

const ZEnterpriseLicenseStatus = z.enum(["active", "expired"]);

export type TEnterpriseLicenseStatus = z.infer<typeof ZEnterpriseLicenseStatus>;

const ZEnterpriseLicenseFeatures = z.object({
  isMultiOrgEnabled: z.boolean(),
  contacts: z.boolean(),
  workspaces: z.number().nullable(),
  whitelabel: z.boolean(),
  removeBranding: z.boolean(),
  twoFactorAuth: z.boolean(),
  sso: z.boolean(),
  saml: z.boolean(),
  spamProtection: z.boolean(),
  aiSmartTools: z.boolean(),
  auditLogs: z.boolean(),
  accessControl: z.boolean(),
  quotas: z.boolean(),
  feedbackDirectories: z.boolean().default(false),
  dashboards: z.boolean().default(false),
  workflows: z.boolean().default(false),
  dataRetention: z.boolean().default(false),
  creatives: z.boolean().default(false),
});

export type TEnterpriseLicenseFeatures = z.infer<typeof ZEnterpriseLicenseFeatures>;

/**
 * The self-serve plan the license server marks a key with (ADR 0097). An active key without one is a
 * contract, so a key from a license server that predates the field reads as a contract.
 */
export const ZLicensePlan = z.enum(["lite", "pro"]);

export type TLicensePlan = z.infer<typeof ZLicensePlan>;

export const ZEnterpriseLicenseDetails = z.object({
  status: ZEnterpriseLicenseStatus,
  features: ZEnterpriseLicenseFeatures,
  plan: ZLicensePlan.optional(),
});

export type TEnterpriseLicenseDetails = z.infer<typeof ZEnterpriseLicenseDetails>;

export type TLicenseStatus =
  | "active"
  | "expired"
  | "instance_mismatch"
  | "unreachable"
  | "invalid_license"
  | "no-license";
