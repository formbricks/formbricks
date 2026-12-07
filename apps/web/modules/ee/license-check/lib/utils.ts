import "server-only";
import { logger } from "@formbricks/logger";
import {
  AUDIT_LOG_ENABLED,
  CLOUD_HOBBY_WORKSPACE_LIMIT,
  IS_FORMBRICKS_CLOUD,
  IS_RECAPTCHA_CONFIGURED,
} from "@/lib/constants";
import { CLOUD_STRIPE_FEATURE_LOOKUP_KEYS } from "@/modules/billing/lib/stripe-catalog";
import type { TEnterpriseLicenseFeatures } from "@/modules/ee/license-check/types/enterprise-license";
import { hasOrganizationEntitlementWithLicenseGuard } from "@/modules/entitlements/lib/checks";
import { isCloudLicenseUsable } from "@/modules/entitlements/lib/cloud-license";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import { getEnterpriseLicense, getLicenseFeatures } from "./license";

// Helper function for feature permissions (e.g., removeBranding, whitelabel)
// On Cloud with organizationId: requires Stripe entitlement + enterprise license guard
// On Self-hosted: requires active license and feature enabled
const getFeaturePermission = async (
  organizationId: string,
  featureKey: keyof Pick<TEnterpriseLicenseFeatures, "removeBranding" | "whitelabel">
): Promise<boolean> => {
  if (IS_FORMBRICKS_CLOUD) {
    return hasOrganizationEntitlementWithLicenseGuard(
      organizationId,
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.HIDE_BRANDING
    );
  } else {
    const license = await getEnterpriseLicense();
    return license.active && !!license.features?.[featureKey];
  }
};

// Helper function for enterprise features that require CUSTOM plan on Cloud
// On Cloud with organizationId: requires Stripe entitlement + enterprise license guard
// On Self-hosted: requires active license AND feature enabled in license
const getCustomPlanFeaturePermission = async (
  organizationId: string,
  featureKey: keyof Pick<
    TEnterpriseLicenseFeatures,
    | "accessControl"
    | "quotas"
    | "contacts"
    | "aiSmartTools"
    | "feedbackDirectories"
    | "dashboards"
    | "workflows"
    | "dataRetention"
  >
): Promise<boolean> => {
  if (IS_FORMBRICKS_CLOUD) {
    const featureLookupKeyMap: Record<string, string> = {
      accessControl: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.RBAC,
      quotas: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.QUOTA_MANAGEMENT,
      contacts: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CONTACTS,
      aiSmartTools: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.AI_SMART_TOOLS,
      feedbackDirectories: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.FEEDBACK_DIRECTORIES,
      dashboards: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.DASHBOARDS,
      workflows: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.WORKFLOWS,
      dataRetention: CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.DATA_RETENTION,
    };
    const lookupKey = featureLookupKeyMap[featureKey];
    if (lookupKey) {
      return hasOrganizationEntitlementWithLicenseGuard(organizationId, lookupKey);
    }
    return false;
  }

  const license = await getEnterpriseLicense();
  if (!license.active) return false;
  const isFeatureEnabled = license.features?.[featureKey] ?? false;
  if (!isFeatureEnabled) return false;
  return true;
};

// Helper function for license-only feature flags (no billing plan check)
// Returns true only if the license is active AND the specific feature is enabled in the license
// Used for features that are controlled purely by the license key, not billing plans
const getSpecificFeatureFlag = async (
  featureKey: keyof Pick<
    TEnterpriseLicenseFeatures,
    "isMultiOrgEnabled" | "contacts" | "twoFactorAuth" | "sso" | "auditLogs"
  >
): Promise<boolean> => {
  const licenseFeatures = await getLicenseFeatures();
  if (!licenseFeatures) return false;
  return typeof licenseFeatures[featureKey] === "boolean" ? licenseFeatures[featureKey] : false;
};

export const getRemoveBrandingPermission = async (organizationId: string): Promise<boolean> => {
  return getFeaturePermission(organizationId, "removeBranding");
};

export const getWhiteLabelPermission = async (organizationId: string): Promise<boolean> => {
  return getFeaturePermission(organizationId, "whitelabel");
};

export const getBiggerUploadFileSizePermission = async (organizationId: string): Promise<boolean> => {
  const entitlementsContext = await getOrganizationEntitlementsContext(organizationId);

  if (!IS_FORMBRICKS_CLOUD) {
    // Any active enterprise license grants the bigger upload size — there is no license feature for
    // it. `licenseActive` rather than the status string for the same reason as the workspace limit
    // below: in grace the cached license is still active while the status already reads
    // "unreachable" or "expired", and gating on the status would drop a licensed instance back to
    // the standard 10 MB cap for the whole window.
    return entitlementsContext.licenseActive;
  }

  const hasPaidCloudCapacity =
    entitlementsContext.limits.workspaces === null ||
    (typeof entitlementsContext.limits.workspaces === "number" && entitlementsContext.limits.workspaces > 1);
  return hasPaidCloudCapacity && isCloudLicenseUsable(entitlementsContext);
};

export const getIsMultiOrgEnabled = async (): Promise<boolean> => {
  return getSpecificFeatureFlag("isMultiOrgEnabled");
};

export const getIsContactsEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "contacts");
};

export const getIsTwoFactorAuthEnabled = async (): Promise<boolean> => {
  return getSpecificFeatureFlag("twoFactorAuth");
};

export const getIsSsoEnabled = async (): Promise<boolean> => {
  return getSpecificFeatureFlag("sso");
};

export const getIsQuotasEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "quotas");
};

export const getIsAISmartToolsEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "aiSmartTools");
};

// Per module instance (Next can load more than one per process): whether the last check found the
// licence withholding audit logging (see below).
let isAuditLogWithheldByLicense = false;

/**
 * The single gate for emitting audit events: every audit entry point asks this, and nothing else
 * reads `AUDIT_LOG_ENABLED` to decide whether an event is written. Self-hosted needs the env var and
 * an active licence with `auditLogs`, so a licence that lapses past its grace period turns logging off
 * like any other Enterprise feature. On Cloud the stream is Formbricks' own operational trail rather
 * than a per-plan feature, so the env var alone decides.
 */
export const getIsAuditLogsEnabled = async (): Promise<boolean> => {
  if (!AUDIT_LOG_ENABLED) return false;
  if (IS_FORMBRICKS_CLOUD) return true;

  const isLicensed = await getSpecificFeatureFlag("auditLogs");
  // An operator who set AUDIT_LOG_ENABLED would otherwise only see the stream go quiet. Warn once each
  // time the licence starts withholding it (missing, lapsed past grace, or without audit logs).
  if (!isLicensed && !isAuditLogWithheldByLicense) {
    logger.warn(
      "AUDIT_LOG_ENABLED is set, but the Enterprise license is not active or does not include audit logs: no audit events are written"
    );
  }
  isAuditLogWithheldByLicense = !isLicensed;
  return isLicensed;
};

export const getIsSamlSsoEnabled = async (): Promise<boolean> => {
  if (IS_FORMBRICKS_CLOUD) {
    return false;
  }
  const licenseFeatures = await getLicenseFeatures();
  if (!licenseFeatures) return false;
  return licenseFeatures.sso && licenseFeatures.saml;
};

export const getIsSpamProtectionEnabled = async (organizationId: string): Promise<boolean> => {
  if (!IS_RECAPTCHA_CONFIGURED) return false;

  if (IS_FORMBRICKS_CLOUD) {
    return hasOrganizationEntitlementWithLicenseGuard(
      organizationId,
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.SPAM_PROTECTION
    );
  }

  const license = await getEnterpriseLicense();
  return license.active && !!license.features?.spamProtection;
};

export const getAccessControlPermission = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "accessControl");
};

export const getIsFeedbackDirectoriesEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "feedbackDirectories");
};

export const getIsDashboardsEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "dashboards");
};

/**
 * Whether the Dashboard viewer role is available: it needs both Access Control (it is a role) and
 * Dashboards (the only thing it can see). The role is offered, assigned and honored only while both
 * are entitled; a lapse locks existing viewers out without changing their role (ADR-0025).
 */
export const getIsDashboardViewerRoleEnabled = async (organizationId: string): Promise<boolean> => {
  const [isAccessControlAllowed, isDashboardsEnabled] = await Promise.all([
    getAccessControlPermission(organizationId),
    getIsDashboardsEnabled(organizationId),
  ]);
  return isAccessControlAllowed && isDashboardsEnabled;
};

export const getIsWorkflowsEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "workflows");
};

export const getIsDataRetentionEnabled = async (organizationId: string): Promise<boolean> => {
  return getCustomPlanFeaturePermission(organizationId, "dataRetention");
};

/**
 * Creatives (ENG-6602) are self-hosted only: always off on Formbricks Cloud, which has no plan that
 * includes them, so unlike `getCustomPlanFeaturePermission` there is no Stripe path. Self-hosted needs an
 * active licence with `creatives`. `organizationId` is unused today; it keeps the signature of the other
 * feature checks so a Cloud plan can be added here without touching callers.
 *
 * Surfaces act on `getCreativesAccess` (`modules/ee/creatives/lib/access.ts`), which turns this into an
 * access level; only delivery, which serves creatives at `full` access alone, needs nothing more.
 */
export const getIsCreativesEnabled = async (_organizationId: string): Promise<boolean> => {
  if (IS_FORMBRICKS_CLOUD) return false;

  const license = await getEnterpriseLicense();
  return license.active && !!license.features?.creatives;
};

export const getBulkInvitePermission = async (organizationId: string): Promise<boolean> => {
  // Bulk invite is gated only on Formbricks Cloud (anti-spam, multi-tenant concern). Self-hosted
  // keeps the original unrestricted behavior for every tier, including community.
  if (!IS_FORMBRICKS_CLOUD) {
    return true;
  }

  return hasOrganizationEntitlementWithLicenseGuard(
    organizationId,
    CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.BULK_INVITE
  );
};

/**
 * Custom CSS additions and edits (ENG-2949, D15). Scale-only on Formbricks Cloud; every self-hosted plan,
 * Community Edition included, may write it without a license. Only the plan half of the rule — the role
 * and processing checks live in `modules/custom-css/lib`, and removal never needs this.
 */
export const getCustomCssPermission = async (organizationId: string): Promise<boolean> => {
  if (!IS_FORMBRICKS_CLOUD) {
    return true;
  }

  return hasOrganizationEntitlementWithLicenseGuard(
    organizationId,
    CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_CSS
  );
};

/**
 * More than one brand kit (ENG-7130, ENG-7662): every plan has one kit; another needs Scale on Cloud or an
 * Enterprise licence self-hosted. There is no brand-kit entitlement in the Stripe catalog, so Cloud reads
 * Scale from its Scale-only `custom-css` key, and self-hosted asks for any active licence, like the bigger
 * upload size. Only creating a kit is gated: existing kits stay editable and pickable after a downgrade.
 */
export const getMultipleBrandKitsPermission = async (organizationId: string): Promise<boolean> => {
  if (IS_FORMBRICKS_CLOUD) {
    return hasOrganizationEntitlementWithLicenseGuard(
      organizationId,
      CLOUD_STRIPE_FEATURE_LOOKUP_KEYS.CUSTOM_CSS
    );
  }
  return (await getOrganizationEntitlementsContext(organizationId)).licenseActive;
};

export const getOrganizationWorkspacesLimit = async (organizationId: string): Promise<number> => {
  const entitlementsContext = await getOrganizationEntitlementsContext(organizationId);

  if (IS_FORMBRICKS_CLOUD) {
    if (!isCloudLicenseUsable(entitlementsContext)) return CLOUD_HOBBY_WORKSPACE_LIMIT;
    return entitlementsContext.limits.workspaces ?? Infinity;
  }

  // Self-hosted limits are already resolved by the entitlements provider, which reads the license's
  // cached `active` flag rather than the narrower live status string. That distinction is the whole
  // point: `getFallbackLevel` (license.ts) enters the grace period documented in
  // `docs/self-hosting/advanced/license-activation.mdx` whenever the live check returns anything but
  // "active" while the cached license is still active and under three days old. So the status can
  // read "unreachable" (the check never completed) or "expired" (it completed and the key has
  // lapsed) while the instance is still active on its cached license. Deriving the limit from the
  // status here would drop that instance to the Community Edition cap for the whole grace window.
  // `null` means unlimited, and an instance with no usable license is resolved to the community cap
  // by the provider.
  return entitlementsContext.limits.workspaces ?? Infinity;
};
