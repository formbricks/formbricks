import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { isSurveyEmailStyled } from "../email-style";
import { getSurveyBrandKitEmailSource } from "./email-source";
import { resolveEmailStyle } from "./resolve-email-style";
import type { TEmailStyleKit } from "./resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "./respondent-email-branding";
import type { TTeamEmailLogo } from "./team-email-logo";

/**
 * How a survey's respondent emails (follow-ups, the verification email) look, as props for their template:
 * the kit's email style, or, when the kit keeps its survey emails in Formbricks' look, no style with the kit's
 * email logo and the organization's respondent-email branding.
 */
export type TSurveyEmailLook =
  | { emailStyle: TResolvedEmailStyle }
  | (TTeamEmailLogo & { emailStyle?: undefined; showFormbricksBranding: boolean });

/**
 * The logo survey emails in the classic look keep, as before email styles: the organization's former email
 * logo (now the kit's own email logo), none where it was removed, otherwise the Formbricks logo. Never the kit's
 * survey logo, which these emails didn't show before; team emails follow their own rule (`getTeamEmailLogo`).
 */
const getClassicSurveyEmailLogo = (kit: TEmailStyleKit): TTeamEmailLogo => {
  const logo = kit.email?.logo;
  if (logo?.type === "none") return { logoUrl: undefined, hideLogo: true };
  if (logo?.type !== "custom") return { logoUrl: undefined, hideLogo: false };
  // The absolute URL the resolver builds for the kit's own logo; the branding flag doesn't touch the logo.
  return { logoUrl: resolveEmailStyle(kit, true).logoUrl ?? undefined, hideLogo: false };
};

/**
 * The look a survey's respondent emails render with (ADR 0098): its kit's email style, never the survey's own
 * styling, with the organization's respondent-email branding (ADR 0097). A kit whose `styleSurveyEmails` is
 * off (every kit that existed at the upgrade, until an owner switches it on) sends them as before email
 * styles: Formbricks' look, the logo they had (`getClassicSurveyEmailLogo`), and the "sent via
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
    return { ...getClassicSurveyEmailLogo(kit), showFormbricksBranding };
  }
  return { emailStyle: resolveEmailStyle(kit, showFormbricksBranding) };
};
