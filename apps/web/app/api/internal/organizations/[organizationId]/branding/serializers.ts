import type { TOrganizationBranding } from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";

/** An organization's branding, as the general settings page edits it. */
export type TOrganizationBrandingResource = TOrganizationBranding & { organizationId: string };

export const serializeOrganizationBranding = (
  organizationId: string,
  branding: TOrganizationBranding
): TOrganizationBrandingResource => ({
  organizationId,
  linkSurveyBranding: branding.linkSurveyBranding,
  inAppSurveyBranding: branding.inAppSurveyBranding,
});
