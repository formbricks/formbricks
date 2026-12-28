import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { findMatchingLocale, getAcceptedLanguages } from "@/lib/utils/locale";
import { getResponseCountBySurveyId } from "@/modules/survey/lib/response";
import { SurveyCompletedMessage } from "@/modules/survey/link/components/survey-completed-message";
import { SurveyInactive } from "@/modules/survey/link/components/survey-inactive";
import { renderSurvey } from "@/modules/survey/link/components/survey-renderer";
import { getSurveyInvitePageLink } from "@/modules/survey/link/lib/invite-link";
import type { TLinkSurveySearchParams } from "@/modules/survey/link/lib/types";
import { getWorkspaceById, getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getMetadataForInviteSurvey } from "@/modules/survey/link/metadata";

export interface InviteSurveyPageProps {
  readonly params: Promise<{ token: string }>;
  readonly searchParams: Promise<TLinkSurveySearchParams>;
}

export const generateMetadata = async (props: InviteSurveyPageProps): Promise<Metadata> => {
  const { token } = await props.params;
  const { lang } = await props.searchParams;
  const { survey, access } = await getSurveyInvitePageLink(token);
  const showsSurveyTitle =
    access.decision === "allow" || access.decision === "survey_closed" || access.decision === "link_inactive";
  return getMetadataForInviteSurvey({
    survey: showsSurveyTitle ? survey : null,
    languageCode: typeof lang === "string" ? lang : undefined,
    acceptedLanguages: await getAcceptedLanguages(),
  });
};

/**
 * `/i/<token>`, an invite link (spec 5.1, "What a link shows", ADR 0093). The gate decides, and this page
 * request never opens the invite: a live one renders without its survey, which the page's one call to
 * `POST /api/internal/survey-invite-opens` fetches. Row 2 (a draft, archived or app survey) is the layout's
 * 404, so it shows the `/s/` not-found page; row 1 is this segment's own not-found, the invite's "link
 * invalid" screen.
 */
export const InviteSurveyPage = async (props: InviteSurveyPageProps) => {
  const { token } = await props.params;
  const searchParams = await props.searchParams;
  const { survey, access } = await getSurveyInvitePageLink(token);

  if (access.decision === "invalid" || !survey) notFound();
  if (access.decision === "survey_unavailable") notFound();

  if (access.decision === "invite_closed") {
    const workspace = (await getWorkspaceById(survey.workspaceId)) ?? undefined;
    if (access.status === "completed") {
      return <SurveyCompletedMessage singleUseMessage={null} workspace={workspace} />;
    }
    // The fixed headings, never the survey's closed message: an invite's screen names nothing of the survey.
    return (
      <SurveyInactive
        status={access.status === "revoked" ? "invite link revoked" : "link expired"}
        workspace={workspace}
      />
    );
  }

  if (access.decision === "link_inactive") {
    const { workspace } = await getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId);
    return <SurveyInactive status="paused" pauseReason={access.pauseReason} workspace={workspace} />;
  }

  // A live invite, or a paused, scheduled or closed survey, whose screens the renderer shows as on /s/.
  const [workspaceContext, locale, acceptedLanguages] = await Promise.all([
    getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId),
    findMatchingLocale(),
    getAcceptedLanguages(),
  ]);
  const responseCount = survey.welcomeCard.showResponseCount
    ? await getResponseCountBySurveyId(survey.id)
    : undefined;

  return renderSurvey({
    survey,
    searchParams,
    isPreview: false,
    workspaceContext,
    locale,
    acceptedLanguages,
    responseCount,
    inviteToken: token,
  });
};
