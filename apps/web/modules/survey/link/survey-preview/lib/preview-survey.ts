import { matchSurveyLanguage } from "@formbricks/i18n-utils/survey-language-match";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TLinkSurvey } from "@/modules/survey/link/lib/data";
import { omitCustomCssSource } from "@/modules/survey/link/lib/respondent-custom-css";
import { resolveLinkSurveyLanguage } from "@/modules/survey/link/lib/utils";

/**
 * The language a preview opens in (ADR 0117): `?lang=` opens any survey language, also one that is off for
 * respondents. Without it, or when it matches nothing, the language is picked as on the live survey, so one
 * that is off never opens by itself.
 */
export const resolvePreviewLanguage = ({
  survey,
  lang,
  acceptedLanguages,
}: {
  survey: Pick<TSurvey, "languages" | "autoSelectLanguage">;
  lang: string | string[] | undefined;
  acceptedLanguages: string[];
}): string => {
  const requested =
    typeof lang === "string"
      ? matchSurveyLanguage(
          survey.languages.map((language) => ({ ...language, enabled: true })),
          lang
        )
      : null;
  return requested ?? resolveLinkSurveyLanguage({ survey, lang: undefined, acceptedLanguages }).languageCode;
};

/**
 * The survey as a preview hands it to the browser. Everything the page source must not carry is gone (the
 * PIN, the editable CSS source, custom scripts, targeting), and so is everything that would keep a reviewer
 * out or watch them (email verification, single use, reCAPTCHA, triggers). Every language is listed, and
 * the language switch shows whenever there is more than one.
 */
export const toPreviewSurvey = (survey: TLinkSurvey): TSurvey => ({
  ...omitCustomCssSource(survey),
  languages: survey.languages.map((language) => ({ ...language, enabled: true })),
  showLanguageSwitch: survey.languages.length > 1,
  pin: null,
  singleUse: null,
  isVerifyEmailEnabled: false,
  recaptcha: null,
  surveyClosedMessage: null,
  customHeadScripts: null,
  triggers: [],
  segment: null,
  followUps: [],
  metadata: {},
  createdBy: null,
});
