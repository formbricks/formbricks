import type { Metadata } from "next";
import { getAcceptedLanguages } from "@/lib/utils/locale";
import { canReadSurveyInWorkspace, getSurveyAuth } from "@/modules/survey/lib/survey-auth";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { getMetadataForSurveyPreview } from "@/modules/survey/link/metadata";
import { renderSurveyPreview } from "./render-survey-preview";

interface SignedInPreviewPageProps {
  readonly params: Promise<{ workspaceId: string; surveyId: string }>;
  readonly searchParams: Promise<TLinkSurveySearchParams>;
}

export const generateMetadata = async (props: SignedInPreviewPageProps): Promise<Metadata> => {
  const [{ workspaceId, surveyId }, { lang }] = await Promise.all([props.params, props.searchParams]);
  // Metadata resolves apart from the page's own check, so the survey is named only to who may read it.
  const canRead = await canReadSurveyInWorkspace(workspaceId, surveyId);
  return getMetadataForSurveyPreview(
    canRead ? surveyId : null,
    typeof lang === "string" ? lang : undefined,
    await getAcceptedLanguages()
  );
};

/**
 * *Open internal preview* in the app: the same preview for a member who may read the survey, whether its preview link
 * is on or off. It lives on the app domain, where the session is, and checks access on every load.
 */
export const SignedInPreviewPage = async (props: SignedInPreviewPageProps) => {
  const { workspaceId, surveyId } = await props.params;
  await getSurveyAuth(workspaceId, surveyId);

  return renderSurveyPreview(surveyId, await props.searchParams);
};
