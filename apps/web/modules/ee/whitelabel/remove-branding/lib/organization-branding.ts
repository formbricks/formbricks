/** Whether the organization's link and in-app surveys show the "Powered by Formbricks" badge. */
export type TOrganizationBranding = { linkSurveyBranding: boolean; inAppSurveyBranding: boolean };

/**
 * Every Formbricks branding switch of the organization, as Organization settings › General edits them: the
 * survey badges, and whether respondent emails print "This email was sent via Formbricks" (ADR 0097). Survey
 * surfaces read only `TOrganizationBranding`; emails read theirs through `getShowFormbricksBrandingInRespondentEmails`.
 */
export type TOrganizationBrandingSettings = TOrganizationBranding & { emailBranding: boolean };

/**
 * Selects the organization's branding with a workspace row. Branding is one setting per organization;
 * the workspace columns of the same name are legacy, kept for one release and no longer read.
 */
export const organizationBrandingSelect = {
  organization: { select: { linkSurveyBranding: true, inAppSurveyBranding: true } },
} as const;

/** Puts the organization's branding where `TWorkspace` keeps it, so every survey surface reads one value. */
export const withOrganizationBranding = <T extends { organization: TOrganizationBranding }>({
  organization,
  ...workspace
}: T): Omit<T, "organization"> & TOrganizationBranding => ({
  ...workspace,
  linkSurveyBranding: organization.linkSurveyBranding,
  inAppSurveyBranding: organization.inAppSurveyBranding,
});
