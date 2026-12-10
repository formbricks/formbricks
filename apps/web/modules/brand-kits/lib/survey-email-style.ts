import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { isSurveyEmailStyled } from "../email-style";
import { getSurveyBrandKitEmailSource } from "./email-source";
import { resolveEmailStyle } from "./resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "./respondent-email-branding";
import { type TTeamEmailLogo, getKitEmailLogoWithoutStyle } from "./team-email-logo";

/**
 * How a survey's respondent emails (follow-ups, the verification email) look, as props for their template:
 * the kit's email style, or, when the kit keeps its survey emails in Formbricks' look, no style with the kit's
 * email logo and the organization's respondent-email branding.
 */
export type TSurveyEmailLook =
  | { emailStyle: TResolvedEmailStyle }
  | (TTeamEmailLogo & { emailStyle?: undefined; showFormbricksBranding: boolean });

/**
 * The look a survey's respondent emails render with (ADR 0098): its kit's email style, never the survey's own
 * styling, with the organization's respondent-email branding (ADR 0097). A kit whose `styleSurveyEmails` is
 * off (every kit that existed at the upgrade, until an owner switches it on) sends them as before email
 * styles: Formbricks' look, the kit's email logo as the organization's email logo was, and the "sent via
 * Formbricks" line still following the organization's switch. Throws `ResourceNotFoundError` for an unknown
 * survey.
 */
export const getSurveyEmailStyle = async (
  surveyId: string,
  organizationId: string
): Promise<TSurveyEmailLook> => {
  const [kit, showFormbricksBranding] = await Promise.all([
    getSurveyBrandKitEmailSource(surveyId),
    getShowFormbricksBrandingInRespondentEmails(organizationId),
  ]);
  if (!isSurveyEmailStyled(kit.email)) {
    return { ...getKitEmailLogoWithoutStyle(kit), showFormbricksBranding };
  }
  return { emailStyle: resolveEmailStyle(kit, showFormbricksBranding) };
};
