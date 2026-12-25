import { Metadata } from "next";
import { notFound } from "next/navigation";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { getSurveyLinkPath } from "@/modules/survey/lib/survey-link";
import { resolveSurveyLook } from "@/modules/survey/lib/survey-look";
import {
  type TLinkSurvey,
  getResponseBySingleUseId,
  getSurveyWithMetadata,
} from "@/modules/survey/link/lib/data";
import { getDistributionLinkId, getLinkPageEntry } from "@/modules/survey/link/lib/link-entry";
import { isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";
import {
  type TSingleUseSearchParam,
  singleSearchParamValue,
} from "@/modules/survey/link/lib/single-use-link";
import { getUnansweredLinkSurveySingleUseAccess } from "@/modules/survey/link/lib/single-use-unanswered";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { resolvePreviewLanguage } from "@/modules/survey/link/survey-preview/lib/preview-survey";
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
  acceptedLanguages: string[],
  linkId = survey.id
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
  const baseMetadata = getSurveyOpenGraphMetadata(linkId, ogTitle, look.styling.brandColor?.light);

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

/** The same for a page whose address must not travel with its link preview. */
const getUnaddressedSurveyMetadata = async (
  survey: TLinkSurvey,
  languageCode: string | undefined,
  acceptedLanguages: string[]
): Promise<Metadata> => {
  const metadata = await getServableSurveyMetadata(survey, languageCode, acceptedLanguages);
  if (metadata.openGraph) delete metadata.openGraph.url;
  return { ...metadata, robots: getSurveyNoIndexRobots() };
};

export const getMetadataForLinkSurvey = async ({
  linkId,
  languageCode,
  acceptedLanguages = [],
  suId,
  suToken,
}: {
  /** The ID in `/s/{linkId}`: a distribution's or a survey's (ADR 0114). */
  linkId: string;
  languageCode?: string;
  acceptedLanguages?: string[];
  /** The single-use link, as it appears in the URL. */
  suId?: TSingleUseSearchParam;
  suToken?: TSingleUseSearchParam;
}): Promise<Metadata> => {
  // The page's own decision, sharing its one resolution per request, so missing and non-public surveys get
  // the same title (ENG-4032).
  const entry = await getLinkPageEntry(linkId, singleSearchParamValue(suId), singleSearchParamValue(suToken));
  if (entry.decision === "not_found") {
    notFound();
  }
  const { survey, distribution } = entry;
  const distributionLinkId = getDistributionLinkId(distribution);

  const pageMetadata: Metadata = {
    alternates: {
      canonical: getSurveyLinkPath(distributionLinkId),
    },
    robots: getSurveyNoIndexRobots(),
  };

  // Where the link would be refused (invite-only without an invite, a bad single-use link) the page shows
  // only "this survey can only be taken by invitation", and for an answered single-use link only "already
  // answered", so the survey's name or welcome headline must not reach <title> / og:title either (ENG-4041).
  const isRefused =
    entry.decision === "link_invalid" ||
    (entry.decision === "inactive" && !entry.namesSurvey) ||
    (entry.decision === "allow" &&
      entry.singleUseId !== undefined &&
      (await getResponseBySingleUseId(survey.id, entry.singleUseId)())?.finished === true);
  if (isRefused) {
    return { ...getGenericSurveyMetadata(), ...pageMetadata };
  }

  return {
    ...(await getServableSurveyMetadata(survey, languageCode, acceptedLanguages, distributionLinkId)),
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

  return getUnaddressedSurveyMetadata(survey, languageCode, acceptedLanguages);
};

/**
 * Metadata for a survey's preview (ADR 0119), whatever the survey's type or status: what `/s/` shows for a
 * live one. Like an invite's it names no address, and no preview is ever indexed.
 */
export const getMetadataForSurveyPreview = async (
  surveyId: string | null,
  languageCode: string | undefined,
  acceptedLanguages: string[]
): Promise<Metadata> => {
  if (!surveyId) return getGenericSurveyMetadata();
  const survey = await getSurveyWithMetadata(surveyId);
  // In the language the page opens in, so it is settled here and matched against every language, and the
  // browser's languages have already had their say.
  const previewLanguage = resolvePreviewLanguage({ survey, lang: languageCode, acceptedLanguages });
  const languages = survey.languages.map((language) => ({ ...language, enabled: true }));
  return getUnaddressedSurveyMetadata({ ...survey, languages }, previewLanguage, []);
};
