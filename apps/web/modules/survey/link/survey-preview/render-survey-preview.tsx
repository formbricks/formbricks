import "server-only";
import {
  APP_RELEASE_VERSION,
  IMPRINT_URL,
  IS_FORMBRICKS_CLOUD,
  PRIVACY_URL,
  TERMS_URL,
} from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { getAcceptedLanguages } from "@/lib/utils/locale";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { SurveyClientWrapper } from "@/modules/survey/link/components/survey-client-wrapper";
import { getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { getLinkSurveyCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { getLinkSurveyResponseCount } from "@/modules/survey/link/lib/response-count";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { AppSurveyPreview } from "./components/app-survey-preview";
import { resolvePreviewLanguage, toPreviewSurvey } from "./lib/preview-survey";
import { getWorkspaceWidgetSettings } from "./lib/widget-settings";

/**
 * A survey's preview (ADR 0119): the last saved version of a link survey or a web/app survey, in any status,
 * with nothing in front of it and nothing saved. The reviewer's page (`/preview/<token>`) and the signed-in
 * one draw it alike; each decides first who may see the survey.
 */
export const renderSurveyPreview = async (surveyId: string, searchParams: TLinkSurveySearchParams) => {
  const survey = await getSurveyWithMetadata(surveyId);
  const [{ workspace, customCss: kitCustomCss }, acceptedLanguages] = await Promise.all([
    getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId),
    getAcceptedLanguages(),
  ]);
  const { styling } = resolveSurveyLook({ kit: workspace, survey });
  const customCss = await getLinkSurveyCustomCss({
    workspaceCustomCss: kitCustomCss,
    allowStyleOverwrite: workspace.styling.allowStyleOverwrite,
    survey,
  });
  const shared = {
    survey: toPreviewSurvey(survey),
    styling,
    customCss,
    publicDomain: getPublicDomain(),
    languageCode: resolvePreviewLanguage({ survey, lang: searchParams.lang, acceptedLanguages }),
    rendererVersion: APP_RELEASE_VERSION,
  };

  if (survey.type === "app") {
    const widgetSettings = await getWorkspaceWidgetSettings(survey.workspaceId);
    return <AppSurveyPreview {...shared} workspace={{ ...widgetSettings, styling: workspace.styling }} />;
  }

  return (
    <SurveyClientWrapper
      {...shared}
      workspace={{ ...workspace, customHeadScripts: null }}
      responseCount={
        survey.welcomeCard.showResponseCount ? await getLinkSurveyResponseCount(survey.id) : undefined
      }
      isEmbed={false}
      isPreview
      isRedirectDisabled
      isSpamProtectionEnabled={false}
      IMPRINT_URL={IMPRINT_URL}
      PRIVACY_URL={PRIVACY_URL}
      TERMS_URL={TERMS_URL}
      IS_FORMBRICKS_CLOUD={IS_FORMBRICKS_CLOUD}
    />
  );
};
