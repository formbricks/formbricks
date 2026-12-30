import "server-only";
import { type TLinkSurvey, getResponseBySingleUseId } from "@/modules/survey/link/lib/data";
import { type TLinkEntryDistribution, getLinkEntry } from "@/modules/survey/link/lib/link-entry";
import type { TSingleUseLinkSurface } from "@/modules/survey/link/lib/single-use-link-metrics";

/**
 * Loads the survey and distribution behind one of the link page's public routes (the PIN check, the
 * verify-email request and `link-survey-continuations`), or `null` when it is "not found". The survey carries the distribution's link
 * settings. A paused, draft or archived distribution and an invite-only Link opened without an invite are
 * "not found" too. They run without a session, so a survey respondents cannot take
 * right now (a draft, archived, non-link, paused, scheduled or completed one) is "not found" here, before
 * anything else is checked, with the same answer as an unknown id. The page shows these as a 404 or as their
 * inactive screen, never their definition (ENG-4032).
 *
 * A single-use survey reached without a valid single-use link is "not found" too, the same way: the page
 * shows it only as "this survey can only be taken by invitation" (ENG-4041). So is one reached through a link
 * that has already been answered, which the page shows only as "already answered": a used link stays valid,
 * and would otherwise keep fetching the survey for whoever holds it. `suId` / `suToken` are the link's raw URL
 * values, which the gate screens pass through.
 *
 * What this does not hide: a valid unanswered link costs one more query than a forged link or an unknown id,
 * so the three can still be told apart by latency, as the page and its metadata can. And `/c` also shows
 * "response submitted" for a contact who already answered, which these routes can't mirror: they have no
 * contact to check (the PIN screen holds a contact id, but a client-supplied one can't be trusted, and a
 * caller who wants the definition just leaves it out). That is no extra exposure, since the same PIN opens
 * the survey on `/s/<id>`.
 */
export const getLinkSurveyOpenForResponses = async ({
  surveyId,
  distributionId,
  suId,
  suToken,
  surface,
}: {
  surveyId: string;
  /** The distribution whose link the gate screen is on; none from a page built before distributions. */
  distributionId?: string;
  suId?: string;
  suToken?: string;
  surface: TSingleUseLinkSurface;
}): Promise<{ survey: TLinkSurvey; distribution: TLinkEntryDistribution } | null> => {
  // The page's own decision for the link the screen is on, so these routes gate exactly as it did. Without
  // a distribution the survey ID names its Survey link (ADR 0114).
  const entry = await getLinkEntry({ linkId: distributionId ?? surveyId, suId, suToken, surface });
  if (entry.decision !== "allow" || entry.survey.id !== surveyId) return null;

  if (entry.singleUseId) {
    const response = await getResponseBySingleUseId(surveyId, entry.singleUseId)();
    if (response?.finished) return null;
  }
  return { survey: entry.survey, distribution: entry.distribution };
};
