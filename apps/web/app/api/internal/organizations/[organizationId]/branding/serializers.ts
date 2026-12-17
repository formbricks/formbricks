import type { TOrganizationBrandingSettings } from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";

/** An organization's branding, as the general settings page edits it. */
export type TOrganizationBrandingResource = TOrganizationBrandingSettings & { organizationId: string };

export const serializeOrganizationBranding = (
  organizationId: string,
  branding: TOrganizationBrandingSettings
): TOrganizationBrandingResource => ({
  organizationId,
  linkSurveyBranding: branding.linkSurveyBranding,
  inAppSurveyBranding: branding.inAppSurveyBranding,
  emailBranding: branding.emailBranding,
});
