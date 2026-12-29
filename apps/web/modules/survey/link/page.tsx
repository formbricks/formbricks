import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ZId } from "@formbricks/types/common";
import { findMatchingLocale, getAcceptedLanguages } from "@/lib/utils/locale";
import { canLinkContinue, readFinishLater } from "@/modules/finish-later/lib/in-progress";
import { readContinueCookie } from "@/modules/finish-later/lib/link-cookie";
import { SurveyInactive } from "@/modules/survey/link/components/survey-inactive";
import { renderSurvey } from "@/modules/survey/link/components/survey-renderer";
import { getResponseBySingleUseId } from "@/modules/survey/link/lib/data";
import { verifyDraftPreviewToken } from "@/modules/survey/link/lib/draft-preview-token";
import { getLinkPageEntry } from "@/modules/survey/link/lib/link-entry";
import { getLinkSurveyResponseCount } from "@/modules/survey/link/lib/response-count";
import { singleSearchParamValue } from "@/modules/survey/link/lib/single-use-link";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getMetadataForLinkSurvey } from "@/modules/survey/link/metadata";

interface LinkSurveyPageProps {
  readonly params: Promise<{
    surveyId: string;
  }>;
  readonly searchParams: Promise<TLinkSurveySearchParams>;
}

export const generateMetadata = async (props: LinkSurveyPageProps): Promise<Metadata> => {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const validId = ZId.safeParse(params.surveyId);
  if (!validId.success) {
    notFound();
  }

  // Extract language code from URL params
  const languageCode = typeof searchParams.lang === "string" ? searchParams.lang : undefined;

  return getMetadataForLinkSurvey({
    linkId: params.surveyId,
    languageCode,
    acceptedLanguages: await getAcceptedLanguages(),
    suId: searchParams.suId,
    suToken: searchParams.suToken,
  });
};

export const LinkSurveyPage = async (props: LinkSurveyPageProps) => {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const validId = ZId.safeParse(params.surveyId);
  if (!validId.success) {
    notFound();
  }

  const isPreview = searchParams.preview === "true";

  /**
   * Optimized data fetching strategy for link surveys
   *
   * PERFORMANCE OPTIMIZATION:
   * We fetch data in carefully staged parallel operations to minimize latency.
   * Each sequential database call adds ~100-300ms for users far from servers.
   *
   * Fetch stages:
   * Stage 1: The link entry decision: distribution and survey (required first - provides config for all other fetches)
   * Stage 2: Parallel fetch of environment context, locale, and conditional single-use response
   *
   * This reduces waterfall from 4-5 levels to 2 levels:
   * - Before: ~400-1500ms added latency for distant users
   * - After: ~200-600ms added latency for distant users
   * - Improvement: 50-60% latency reduction
   *
   * CACHING NOTE:
   * getLinkPageEntry is wrapped in React's cache(), so the call from
   * generateMetadata and this page component are automatically deduplicated.
   */

  // Stage 1: the link entry decision (ADR 0114): the distribution the ID names, its survey with the
  // distribution's link settings, and what the link may show. Only a survey this page may serve comes back,
  // so no screen below can confirm a non-public one exists (ENG-4032).
  const entry = await getLinkPageEntry(
    params.surveyId,
    singleSearchParamValue(searchParams.suId),
    singleSearchParamValue(searchParams.suToken)
  );
  if (entry.decision === "not_found") {
    return notFound();
  }
  const { distribution } = entry;
  const isDraftPreview =
    isPreview &&
    entry.decision === "inactive" &&
    entry.pauseReason === "draft" &&
    verifyDraftPreviewToken(singleSearchParamValue(searchParams.previewToken), distribution.id);
  // The PIN route refuses a draft, so its preview would be stuck on the PIN screen.
  const survey = isDraftPreview ? { ...entry.survey, pin: null } : entry.survey;

  if (entry.decision !== "allow" && !isDraftPreview) {
    const environmentContext = await getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId);
    return entry.decision === "inactive" ? (
      <SurveyInactive
        status={entry.status}
        pauseReason={entry.pauseReason}
        surveyClosedMessage={survey.surveyClosedMessage}
        workspace={environmentContext.workspace}
      />
    ) : (
      <SurveyInactive status="link invalid" workspace={environmentContext.workspace} />
    );
  }
  const singleUseId = entry.decision === "allow" ? entry.singleUseId : undefined;

  const isFinishLaterOn = readFinishLater(distribution.finishLater)?.enabled === true;
  // Only a key's presence, so a visitor without one costs nothing more. The key itself is checked by the call
  // the page then makes, after the PIN and the email check (ADR 0124).
  const mayContinue =
    canLinkContinue({
      isFinishLaterOn,
      isPreview,
      singleUseId,
      offlineSupport: searchParams.offlineSupport === "true",
    }) && readContinueCookie(await headers(), distribution.id) !== null;

  // Stage 2: Parallel fetch of all remaining data
  const [workspaceContext, locale, acceptedLanguages, singleUseResponse, responseCount] = await Promise.all([
    getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId),
    findMatchingLocale(),
    getAcceptedLanguages(),
    // Only fetch single-use response if we have a validated ID
    singleUseId ? getResponseBySingleUseId(survey.id, singleUseId)() : Promise.resolve(undefined),
    // Only when the welcome card shows it; cached for a minute (ENG-3774)
    survey.welcomeCard.showResponseCount ? getLinkSurveyResponseCount(survey.id) : Promise.resolve(undefined),
  ]);

  const singleUseResponseSummary = singleUseResponse
    ? { id: singleUseResponse.id, finished: singleUseResponse.finished }
    : undefined;

  // Pass all pre-fetched data to renderer
  return renderSurvey({
    survey,
    distribution,
    isFinishLaterOn,
    mayContinue,
    searchParams,
    singleUseId,
    singleUseResponse: singleUseResponseSummary,
    allowUrlUserIdLookup: true,
    isPreview,
    workspaceContext,
    locale,
    acceptedLanguages,
    responseCount,
  });
};
