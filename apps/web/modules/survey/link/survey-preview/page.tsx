import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache as reactCache } from "react";
import { getAcceptedLanguages } from "@/lib/utils/locale";
import { findSurveyIdByPreviewToken } from "@/modules/survey-preview-link/lib/service";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { getMetadataForSurveyPreview } from "@/modules/survey/link/metadata";
import { renderSurveyPreview } from "./render-survey-preview";

interface PreviewLinkPageProps {
  readonly params: Promise<{ token: string }>;
  readonly searchParams: Promise<TLinkSurveySearchParams>;
}

/** One lookup for the page and its metadata. */
const getSurveyIdOfToken = reactCache(findSurveyIdByPreviewToken);

export const generateMetadata = async (props: PreviewLinkPageProps): Promise<Metadata> => {
  const [{ token }, { lang }] = await Promise.all([props.params, props.searchParams]);
  return getMetadataForSurveyPreview(
    await getSurveyIdOfToken(token),
    typeof lang === "string" ? lang : undefined,
    await getAcceptedLanguages()
  );
};

/**
 * `/preview/<token>`, a survey's preview link (ADR 0117): no login, any status. The token is the only thing
 * checked; a wrong, reset or turned-off one shows the page `/s/` shows for a survey that isn't there.
 */
export const PreviewLinkPage = async (props: PreviewLinkPageProps) => {
  const { token } = await props.params;
  const surveyId = await getSurveyIdOfToken(token);
  if (!surveyId) notFound();

  return renderSurveyPreview(surveyId, await props.searchParams);
};
