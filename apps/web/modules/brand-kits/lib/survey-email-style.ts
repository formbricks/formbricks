import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { getSurveyBrandKitEmailSource } from "./email-source";
import { resolveEmailStyle } from "./resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "./respondent-email-branding";

/**
 * The email style a survey's respondent emails (follow-ups, the verification email) render with: its kit's,
 * never the survey's own styling (ADR 0099), with the organization's respondent-email branding (ADR 0098).
 * Throws `ResourceNotFoundError` for an unknown survey.
 */
export const getSurveyEmailStyle = async (
  surveyId: string,
  organizationId: string
): Promise<TResolvedEmailStyle> => {
  const [kit, showFormbricksBranding] = await Promise.all([
    getSurveyBrandKitEmailSource(surveyId),
    getShowFormbricksBrandingInRespondentEmails(organizationId),
  ]);
  return resolveEmailStyle(kit, showFormbricksBranding);
};
