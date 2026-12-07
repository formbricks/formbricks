import { Metadata } from "next";
import { notFound } from "next/navigation";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import { type TLinkSurvey, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";
import type { TSingleUseSearchParam } from "@/modules/survey/link/lib/single-use-link";
import { getUnansweredLinkSurveySingleUseAccess } from "@/modules/survey/link/lib/single-use-unanswered";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { getBasicSurveyMetadata, getSurveyOpenGraphMetadata } from "./lib/metadata-utils";

/**
 * Every page that shows a survey to a respondent asks search engines not to index it, whatever the survey's
 * settings: a personal /c/ link that ends up public must not be indexed any more than an /s/ one (ENG-7436).
 * Links are still followed. A fresh object per call, since Next receives it by reference.
 */
const getSurveyNoIndexRobots = (): Metadata["robots"] => ({
  index: false,
  follow: true,
  googleBot: {
    index: false,
    follow: true,
    noimageindex: true,
  },
});

/**
 * What a survey page shows while it can't name the survey: /c/<token> with a bad token or a survey that isn't
 * public, and /s/<id> for a single-use survey opened without a valid link. It carries the same no-index rules
 * as a named survey. A fresh object per call, since Next receives it by reference.
 */
export const getGenericSurveyMetadata = (): Metadata => ({
  title: "Survey",
  description: "Please complete this survey.",
  robots: getSurveyNoIndexRobots(),
});

/** Title, description, social previews and favicon for a survey the link page serves. */
const getServableSurveyMetadata = async (
  survey: TLinkSurvey,
  languageCode: string | undefined,
  acceptedLanguages: string[]
): Promise<Metadata> => {
  const { title, ogTitle, description, ogImage } = await getBasicSurveyMetadata(
    survey.id,
    languageCode,
    survey,
    acceptedLanguages
  );

  const workspaceContext = await getWorkspaceContextForLinkSurvey(survey.workspaceId, survey.brandKitId);
  // The survey's look decides the brand color of the generated preview image, the favicon and the
  // link preview image. The kit's favicon and image need a plan that can remove branding (ENG-7667).
  const look = resolveSurveyLook({
    kit: { ...workspaceContext.workspace, ...workspaceContext.brandKitImages },
    survey: { styling: survey.styling, metadata: { ogImage } },
    isBrandingRemovable: await getRemoveBrandingPermission(workspaceContext.organizationId),
  });
  const linkPreviewImage = look.linkPreviewImage ?? undefined;

  // Use the shared function for creating the base metadata but override with custom data
  const baseMetadata = getSurveyOpenGraphMetadata(survey.id, ogTitle, look.styling.brandColor?.light);

  // Override with the custom image URL
  if (baseMetadata.openGraph) {
    baseMetadata.openGraph.images = linkPreviewImage ?? baseMetadata.openGraph.images;
    baseMetadata.openGraph.description = description;
  }

  if (baseMetadata.twitter) {
    baseMetadata.twitter.images = linkPreviewImage ?? baseMetadata.twitter.images;
    baseMetadata.twitter.description = description;
  }

  return {
    // With Remove Branding on, `absolute` skips the root layout's "%s | Formbricks" template, so the
    // tab shows only the survey's own title (ENG-7138).
    title: workspaceContext.workspace.linkSurveyBranding ? title : { absolute: title },
    description,
    ...baseMetadata,
    ...(look.faviconUrl && { icons: look.faviconUrl }),
  };
};

export const getMetadataForLinkSurvey = async ({
  surveyId,
  languageCode,
  acceptedLanguages = [],
  suId,
  suToken,
}: {
  surveyId: string;
  languageCode?: string;
  acceptedLanguages?: string[];
  /** The single-use link, as it appears in the URL. */
  suId?: TSingleUseSearchParam;
  suToken?: TSingleUseSearchParam;
}): Promise<Metadata> => {
  // An unknown id takes the same notFound() path as a non-public one, so both get the same page title
  // (ENG-4032). Their responses can still differ in size and timing, since a missing row loads faster.
  const survey = await getSurveyWithMetadata(surveyId).catch((error: unknown) => {
    if (error instanceof ResourceNotFoundError) {
      notFound();
    }
    throw error;
  });

  // Same gate as the page: an archived survey's name must not reach <title> or og:title on its 404.
  if (!isLinkSurveyServable(survey)) {
    notFound();
  }

  const pageMetadata: Metadata = {
    alternates: {
      canonical: `/s/${surveyId}`,
    },
    robots: getSurveyNoIndexRobots(),
  };

  // Same single-use gate as the page, sharing its one resolution per request. Without a valid link the page
  // shows only "this survey can only be taken by invitation", and for an answered one only "already
  // answered", so the survey's name or welcome headline must not reach <title> / og:title above either
  // (ENG-4041).
  const singleUse = await getUnansweredLinkSurveySingleUseAccess({
    survey,
    suId,
    suToken,
    surface: "link_page",
  });
  if (!singleUse.allowed) {
    return { ...getGenericSurveyMetadata(), ...pageMetadata };
  }

  return {
    ...(await getServableSurveyMetadata(survey, languageCode, acceptedLanguages)),
    ...pageMetadata,
  };
};

/**
 * Metadata for /c/<token>, once the token has named a survey. The page 404s a survey that is no longer
 * public (draft, archived, non-link) even with a valid token, so its name or welcome headline must not
 * reach <title> / og:title either (ENG-4032). A survey that can't be loaded gets the same generic metadata, and
 * so does a single-use survey opened without its link, which the page shows as "link invalid", or through one
 * already answered (ENG-4041). Every case carries the same no-index rules as /s, but not its canonical URL
 * (ENG-7436).
 */
export const getMetadataForContactSurvey = async ({
  surveyId,
  acceptedLanguages = [],
  suId,
  suToken,
}: {
  surveyId: string;
  acceptedLanguages?: string[];
  /** The single-use link, as it appears in the URL. */
  suId?: TSingleUseSearchParam;
  suToken?: TSingleUseSearchParam;
}): Promise<Metadata> => {
  const survey = await getSurveyWithMetadata(surveyId).catch(() => null);
  if (!survey || !isLinkSurveyServable(survey)) {
    return getGenericSurveyMetadata();
  }

  // Shares the contact page's one resolution per request.
  const singleUse = await getUnansweredLinkSurveySingleUseAccess({
    survey,
    suId,
    suToken,
    surface: "contact_link_page",
  });
  if (!singleUse.allowed) {
    return getGenericSurveyMetadata();
  }
  return {
    ...(await getServableSurveyMetadata(survey, undefined, acceptedLanguages)),
    robots: getSurveyNoIndexRobots(),
  };
};

/**
 * Metadata for /i/<token> (spec 5.1, "Page title and link preview"): a live invite, or one whose survey is
 * paused, scheduled or closed, shows what /s/ shows for its survey: the same for every invite of the survey,
 * built without the invite's Embedded Data (recall shows its fallback). The preview carries no address of
 * the survey, so its ID stays out of an invite link's preview. An unknown, completed, revoked or expired
 * invite, and a survey the page 404s, get the generic metadata.
 */
export const getMetadataForInviteSurvey = async ({
  survey,
  languageCode,
  acceptedLanguages = [],
}: {
  survey: TLinkSurvey | null;
  languageCode?: string;
  acceptedLanguages?: string[];
}): Promise<Metadata> => {
  if (!survey || !isLinkSurveyServable(survey)) return getGenericSurveyMetadata();

  const metadata = await getServableSurveyMetadata(survey, languageCode, acceptedLanguages);
  if (metadata.openGraph) delete metadata.openGraph.url;
  return { ...metadata, robots: getSurveyNoIndexRobots() };
};
