import "server-only";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { type TLinkSurvey, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";

/**
 * Loads the survey behind a public link page (/s/<id>, /c/<token>) and returns it only when the page may
 * serve it at all: `null` for a missing survey and for a draft, archived or non-link one.
 *
 * Pages take the survey from here, so they never hold a survey they must not serve. Any early return they
 * render (an invalid single-use link, "already responded") would otherwise confirm that a non-public survey
 * exists and show its workspace's branding (ENG-4032).
 *
 * Infrastructure failures propagate to the route's error boundary (ENG-8217).
 */
export const getServableLinkSurvey = async (surveyId: string): Promise<TLinkSurvey | null> => {
  let survey: TLinkSurvey;
  try {
    survey = await getSurveyWithMetadata(surveyId);
  } catch (error) {
    if (error instanceof ResourceNotFoundError) {
      return null;
    }
    throw error;
  }
  return isLinkSurveyServable(survey) ? survey : null;
};
