import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findMatchingLocale, getAcceptedLanguages } from "@/lib/utils/locale";
import { getTranslate } from "@/lingodotdev/server";
import { verifyContactSurveyToken } from "@/modules/ee/contacts/lib/contact-survey-link";
import { SurveyInactive } from "@/modules/survey/link/components/survey-inactive";
import { renderSurvey } from "@/modules/survey/link/components/survey-renderer";
import { getExistingContactResponse, getResponseBySingleUseId } from "@/modules/survey/link/lib/data";
import { getSurveyLinkPause } from "@/modules/survey/link/lib/link-entry";
import { getLinkSurveyResponseCount } from "@/modules/survey/link/lib/response-count";
import { getServableLinkSurvey } from "@/modules/survey/link/lib/servable-survey";
import { getLinkSurveySingleUseAccess } from "@/modules/survey/link/lib/single-use-link";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getWorkspaceById } from "@/modules/survey/link/lib/workspace";
import { getGenericSurveyMetadata, getMetadataForContactSurvey } from "@/modules/survey/link/metadata";

interface ContactSurveyPageProps {
  readonly params: Promise<{
    jwt: string;
  }>;
  readonly searchParams: Promise<TLinkSurveySearchParams>;
}

export const generateMetadata = async (props: ContactSurveyPageProps): Promise<Metadata> => {
  const { jwt } = await props.params;
  const { suId, suToken } = await props.searchParams;
  try {
    const result = verifyContactSurveyToken(jwt);
    if (!result.ok) {
      return getGenericSurveyMetadata();
    }
    return await getMetadataForContactSurvey({
      surveyId: result.data.surveyId,
      acceptedLanguages: await getAcceptedLanguages(),
      suId,
      suToken,
    });
  } catch {
    // A token or lookup failure still gets generic metadata rather than an error page.
    return getGenericSurveyMetadata();
  }
};

export const ContactSurveyPage = async (props: ContactSurveyPageProps) => {
  const searchParams = await props.searchParams;
  const params = await props.params;

  const t = await getTranslate();
  const { jwt } = params;
  const { preview, suId, suToken } = searchParams;

  const result = verifyContactSurveyToken(jwt);
  if (!result.ok) {
    if (
      result.error.type === "bad_request" &&
      result.error.details?.some((detail) => detail.issue === "token_expired")
    ) {
      return <SurveyInactive surveyClosedMessage={{ heading: t("c.link_expired") }} status="link expired" />;
    }
    // When token is invalid, we don't have survey data to get workspace branding settings
    // So we show SurveyInactive without workspace data (shows branding by default for backward compatibility)
    return <SurveyInactive status="link invalid" />;
  }

  const { surveyId, contactId } = result.data;

  // ENG-3228: the link-survey loader, not the authenticated one: this page renders the survey into a client
  // component for whoever opens the contact link. Only a survey this page may serve comes back, so neither
  // early return below can confirm that a non-public one exists (ENG-4032).
  const existingResponse = await getExistingContactResponse(surveyId, contactId)();
  if (existingResponse?.finished) {
    const survey = await getServableLinkSurvey(surveyId);
    if (!survey) {
      notFound();
    }
    const workspace = await getWorkspaceById(survey.workspaceId);
    return <SurveyInactive status="response submitted" workspace={workspace ?? undefined} />;
  }

  const isPreview = preview === "true";
  const survey = await getServableLinkSurvey(surveyId);
  if (!survey) {
    notFound();
  }

  const singleUse = getLinkSurveySingleUseAccess({ survey, suId, suToken, surface: "contact_link_page" });
  if (!singleUse.allowed) {
    const workspaceContext = await getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId);
    return <SurveyInactive status="link invalid" workspace={workspaceContext.workspace} />;
  }
  const { singleUseId } = singleUse;

  // A personal link answers through the Survey link (ADR 0113), whose writes are refused while it isn't
  // active. A paused, scheduled or closed survey wins: the renderer shows its own screen.
  const surveyLinkPause = survey.status === "inProgress" ? await getSurveyLinkPause(survey.id) : null;
  if (surveyLinkPause) {
    const workspaceContext = await getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId);
    return (
      <SurveyInactive
        status="paused"
        isScheduled={surveyLinkPause.isScheduled}
        workspace={workspaceContext.workspace}
      />
    );
  }

  // Parallel fetch of workspace context, locale, the respondent's browser languages and the response count
  const [workspaceContext, locale, acceptedLanguages, singleUseLinkResponse, responseCount] =
    await Promise.all([
      getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId),
      findMatchingLocale(),
      getAcceptedLanguages(),
      // The single-use link's own response, whoever gave it. Once finished, the link is "already answered"
      // here as on /s, which is also what the PIN and verify-email routes answer for it (ENG-4041): the
      // client routes accept one response per single-use id, so the link is spent whichever contact opens it.
      singleUseId ? getResponseBySingleUseId(survey.id, singleUseId)() : Promise.resolve(null),
      // Only when the welcome card shows it; cached for a minute (ENG-3774)
      survey.welcomeCard.showResponseCount
        ? getLinkSurveyResponseCount(survey.id)
        : Promise.resolve(undefined),
    ]);
  // Hand the renderer the row this page should resume, so the survey client updates it instead of creating a
  // second response: the single-use link's own response when the link carries one, otherwise the contact's
  // unfinished attempt (a finished one returned above as "response submitted" already).
  const resumableResponse = singleUseId ? singleUseLinkResponse : existingResponse;
  const singleUseResponse = resumableResponse
    ? { id: resumableResponse.id, finished: resumableResponse.finished }
    : undefined;

  return renderSurvey({
    survey,
    searchParams,
    contactId,
    isPreview,
    singleUseId,
    singleUseResponse,
    workspaceContext,
    locale,
    acceptedLanguages,
    responseCount,
  });
};
