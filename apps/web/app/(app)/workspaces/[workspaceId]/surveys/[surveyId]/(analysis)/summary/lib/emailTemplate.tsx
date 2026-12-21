import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getSurvey } from "@/lib/survey/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";
import { getPreviewEmailTemplateHtml } from "@/modules/email/components/preview-email-template";
import { getSurveyLinkUrl } from "@/modules/survey/lib/survey-link";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { extractEmailBodyFragment } from "./emailTemplateFragment";

export const getEmailTemplateHtml = async (surveyId: string, locale: string) => {
  const t = await getTranslate();
  const survey = await getSurvey(surveyId);
  if (!survey) {
    throw new ResourceNotFoundError(t("common.survey"), surveyId);
  }
  const kit = await getSurveyBrandKitLook(survey.id);

  const { styling } = resolveSurveyLook({ kit, survey });
  const surveyUrl = getSurveyLinkUrl(getPublicDomain(), survey.id);
  const html = await getPreviewEmailTemplateHtml(survey, surveyUrl, styling, locale, t);

  return extractEmailBodyFragment(html);
};
