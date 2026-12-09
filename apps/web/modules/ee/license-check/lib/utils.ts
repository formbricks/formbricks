import "server-only";
import { logger } from "@formbricks/logger";
import {
  AUDIT_LOG_ENABLED,
  CLOUD_HOBBY_WORKSPACE_LIMIT,
  IS_FORMBRICKS_CLOUD,
  IS_RECAPTCHA_CONFIGURED,
} from "@/lib/constants";
import { isCloudLicenseUsable } from "@/modules/entitlements/lib/cloud-license";
import { isFeatureOn, isInstanceLicenseFeatureOn } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationEntitlementsContext } from "@/modules/entitlements/lib/provider";
import { getLicenseFeatures } from "./license";

// These helpers are thin wrappers that read On from the feature-access lookup
// (`modules/entitlements/lib/feature-access.ts`, ADR 0070). They go call site by call site; new code
// reads the lookup directly. A few keep today's logic where the feature's own key would change
// behaviour (whitelabel, 1 GB uploads, brand kits and Creatives on Cloud) until ENG-7847 moves them.

export const getRemoveBrandingPermission = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "hide-branding");
};

export const getWhiteLabelPermission = async (organizationId: string): Promise<boolean> => {
  // Cloud has no whitelabel plan yet: it reads hide-branding, as before (ENG-7847).
  return isFeatureOn(organizationId, IS_FORMBRICKS_CLOUD ? "hide-branding" : "whitelabel");
};

export const getBiggerUploadFileSizePermission = async (organizationId: string): Promise<boolean> => {
  if (!IS_FORMBRICKS_CLOUD) {
    // Any active license grants the bigger upload size, grace period included: the lookup reads the
    // license's cached `active` flag, not the status string, which already reads "unreachable" or
    // "expired" in grace and would drop a licensed instance back to the standard 10 MB cap for the
    // whole window.
    return isFeatureOn(organizationId, "uploads-1gb");
  }

  // Cloud keeps today's proxy (more than one workspace) until ENG-7847 reads `uploads-1gb`.
  const entitlementsContext = await getOrganizationEntitlementsContext(organizationId);
  const hasPaidCloudCapacity =
    entitlementsContext.limits.workspaces === null ||
    (typeof entitlementsContext.limits.workspaces === "number" && entitlementsContext.limits.workspaces > 1);
  return hasPaidCloudCapacity && isCloudLicenseUsable(entitlementsContext);
};

// Multi-org belongs to the instance, not to one organization, so it stays outside the lookup (E19).
export const getIsMultiOrgEnabled = async (): Promise<boolean> => {
  const licenseFeatures = await getLicenseFeatures();
  return licenseFeatures?.isMultiOrgEnabled === true;
};

export const getIsContactsEnabled = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "contacts");
};

export const getIsTwoFactorAuthEnabled = async (): Promise<boolean> => {
  return isInstanceLicenseFeatureOn("two-factor");
};

export const getIsSsoEnabled = async (): Promise<boolean> => {
  return isInstanceLicenseFeatureOn("sso");
};

export const getIsQuotasEnabled = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "quota-management");
};

export const getIsAISmartToolsEnabled = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "ai-smart-tools");
};

// Per module instance (Next can load more than one per process): whether the last check found the
// licence withholding audit logging (see below).
let isAuditLogWithheldByLicense = false;

/**
 * The single gate for emitting audit events: every audit entry point asks this, and nothing else
 * reads `AUDIT_LOG_ENABLED` to decide whether an event is written. Self-hosted needs the env var and
 * an active licence with `auditLogs`, so a licence that lapses past its grace period turns logging off
 * like any other Enterprise feature. On Cloud the stream is Formbricks' own operational trail rather
 * than a per-plan feature (a fixed entry of the lookup), so the env var alone decides.
 */
export const getIsAuditLogsEnabled = async (): Promise<boolean> => {
  if (!AUDIT_LOG_ENABLED) return false;
  if (IS_FORMBRICKS_CLOUD) return true;

  const isLicensed = await isInstanceLicenseFeatureOn("audit-logs");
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

// Never On on Cloud (a fixed entry of the lookup); self-hosted needs both `sso` and `saml`.
export const getIsSamlSsoEnabled = async (): Promise<boolean> => {
  return isInstanceLicenseFeatureOn("saml");
};

export const getIsSpamProtectionEnabled = async (organizationId: string): Promise<boolean> => {
  if (!IS_RECAPTCHA_CONFIGURED) return false;
  return isFeatureOn(organizationId, "spam-protection");
};

export const getAccessControlPermission = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "rbac");
};

export const getIsFeedbackDirectoriesEnabled = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "feedback-directories");
};

export const getIsDashboardsEnabled = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "dashboards");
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
  return isFeatureOn(organizationId, "workflows");
};

export const getIsDataRetentionEnabled = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "data-retention");
};

/**
 * Creatives (ENG-6602) stay off on Formbricks Cloud for now, whatever the plan carries: ENG-7847 lets
 * the `creatives` key turn them on there. Self-hosted needs an active licence with `creatives`.
 *
 * Surfaces act on `getCreativesAccess` (`modules/ee/creatives/lib/access.ts`), which turns this into an
 * access level; only delivery, which serves creatives at `full` access alone, needs nothing more.
 */
export const getIsCreativesEnabled = async (organizationId: string): Promise<boolean> => {
  if (IS_FORMBRICKS_CLOUD) return false;
  return isFeatureOn(organizationId, "creatives");
};

/**
 * Bulk invite is gated only on Formbricks Cloud (anti-spam, multi-tenant concern). Self-hosted keeps the
 * original unrestricted behavior for every tier, including community (a fixed entry of the lookup).
 */
export const getBulkInvitePermission = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "bulk-invite");
};

/**
 * Custom CSS additions and edits (ENG-2949, D15). A plan feature on Formbricks Cloud; every self-hosted
 * plan, Community Edition included, may write it without a license (a fixed entry of the lookup). Only
 * the plan half of the rule — the role and processing checks live in `modules/custom-css/lib`, and
 * removal never needs this.
 */
export const getCustomCssPermission = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, "custom-css");
};

/**
 * More than one brand kit (ENG-7130, ENG-7662): every plan has one kit; another needs any active licence
 * self-hosted. Cloud still reads its `custom-css` key, as before, until ENG-7847 reads `brand-kits`. Only
 * creating a kit is gated: existing kits stay editable and pickable after a downgrade.
 */
export const getMultipleBrandKitsPermission = async (organizationId: string): Promise<boolean> => {
  return isFeatureOn(organizationId, IS_FORMBRICKS_CLOUD ? "custom-css" : "brand-kits");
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
