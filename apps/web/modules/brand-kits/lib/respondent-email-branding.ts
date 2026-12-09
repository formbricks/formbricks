import "server-only";
import { prisma } from "@formbricks/database";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";

/**
 * Whether respondent emails of an organization print "This email was sent via Formbricks" (ADR 0097).
 * Every respondent email (sends, the kit preview and test email, the step preview) asks here, so the
 * organization setting is read in one place.
 *
 * The organization's switch (`Organization.emailBranding`, default shown) hides the line only while the plan
 * can remove branding (`getRemoveBrandingPermission`): an organization that loses the plan gets the line back,
 * its stored switch kept for when the plan returns. An unknown organization shows it.
 */
export const getShowFormbricksBrandingInRespondentEmails = async (
  organizationId: string
): Promise<boolean> => {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { emailBranding: true },
  });
  if (!organization || organization.emailBranding) return true;
  return !(await getRemoveBrandingPermission(organizationId));
};
