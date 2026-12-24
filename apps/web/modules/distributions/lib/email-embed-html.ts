import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getSurvey } from "@/lib/survey/service";
import { getTranslate } from "@/lingodotdev/server";
import { getSurveyBrandKitLook } from "@/modules/brand-kits/lib/service";
import { getPreviewEmailTemplateHtml } from "@/modules/email/components/preview-email-template";
import { extractEmailBodyFragment } from "@/modules/email/lib/email-body-fragment";
import { getSurveyLinkUrl } from "@/modules/survey/lib/survey-link";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";

/**
 * The survey's first question as an email body, linking to `linkId`'s `/s/` link (an Email embed's own, or
 * the survey's ID for its Survey link). `html` opens the survey in preview mode, for the app's preview
 * frame; `code` collects real responses, for pasting into an email tool and for the emailed preview.
 */
export const getEmailEmbedHtml = async ({
  surveyId,
  locale,
  linkId,
}: {
  surveyId: string;
  locale: string;
  linkId: string;
}): Promise<{ html: string; code: string }> => {
  const t = await getTranslate();
  const survey = await getSurvey(surveyId);
  if (!survey) {
    throw new ResourceNotFoundError(t("common.survey"), surveyId);
  }
  const kit = await getSurveyBrandKitLook(survey.id);

  const { styling } = resolveSurveyLook({ kit, survey });
  const surveyUrl = getSurveyLinkUrl(getPublicDomain(), linkId);
  const [html, code] = await Promise.all(
    (["preview", "live"] as const).map(async (mode) =>
      extractEmailBodyFragment(await getPreviewEmailTemplateHtml(survey, surveyUrl, styling, locale, t, mode))
    )
  );

  return { html, code };
};
