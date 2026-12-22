import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { ZSurveyMetadata, ZSurveyRecaptcha } from "@formbricks/types/surveys/types";
import { getDistributionLinkId, getSurveyLinkPath } from "@/modules/survey/lib/survey-link";
import { type TLinkSurvey, getSurveyWithMetadata } from "@/modules/survey/link/lib/data";
import { isLinkSurveyServable } from "@/modules/survey/link/lib/public-access";
import { getLinkSurveySingleUseAccess } from "@/modules/survey/link/lib/single-use-link";
import type { TSingleUseLinkSurface } from "@/modules/survey/link/lib/single-use-link-metrics";

const selectLinkEntryDistribution = {
  id: true,
  name: true,
  surveyId: true,
  isSurveyLink: true,
  type: true,
  status: true,
  access: true,
  pin: true,
  isVerifyEmailEnabled: true,
  recaptcha: true,
  metadata: true,
  slug: true,
} satisfies Prisma.DistributionSelect;

export type TLinkEntryDistribution = Prisma.DistributionGetPayload<{
  select: typeof selectLinkEntryDistribution;
}>;

export { getDistributionLinkId } from "@/modules/survey/lib/survey-link";

type TLinkEntryFound = {
  /** The survey, with the link settings (PIN, email verification, reCAPTCHA, share card) of the distribution. */
  survey: TLinkSurvey;
  distribution: TLinkEntryDistribution;
};

/**
 * What `/s/{linkId}` shows, decided in the spec's gate order: survey servable → survey status →
 * distribution status → who may answer. Email verification, PIN and reCAPTCHA come after, on the page, from
 * `gates`.
 *
 * - `not_found`: the page 404s, the same for an unknown ID and for a survey the page doesn't serve (ENG-4032).
 * - `inactive`: the paused, scheduled or closed screen. A draft distribution is "not open yet" (scheduled),
 *   a paused or archived one is paused. `namesSurvey` is false when the link would be refused even if it
 *   were open, so the page metadata must not name the survey either.
 * - `link_invalid`: an invite-only Link opened without an invite, or a bad single-use link.
 */
export type TLinkEntry =
  | { decision: "not_found" }
  | (TLinkEntryFound & {
      decision: "inactive";
      status: "paused" | "completed";
      isScheduled: boolean;
      namesSurvey: boolean;
    })
  | (TLinkEntryFound & { decision: "link_invalid" })
  | (TLinkEntryFound & {
      decision: "allow";
      singleUseId?: string;
      gates: { pin: boolean; verifyEmail: boolean; recaptcha: boolean };
    });

/**
 * The distribution a link ID names: a distribution ID first, then a survey ID, which names its Survey link
 * (ADR 0110). One query: survey IDs (cuid) and distribution IDs (cuid2) never collide in practice, and when
 * both match the distribution ID wins.
 */
const findLinkDistribution = async (linkId: string): Promise<TLinkEntryDistribution | null> => {
  const matches = await prisma.distribution.findMany({
    where: { OR: [{ id: linkId }, { surveyId: linkId, isSurveyLink: true }] },
    select: selectLinkEntryDistribution,
    take: 2,
  });
  return matches.find((distribution) => distribution.id === linkId) ?? matches[0] ?? null;
};

const loadSurvey = async (surveyId: string): Promise<TLinkSurvey | null> => {
  try {
    return await getSurveyWithMetadata(surveyId);
  } catch (error) {
    if (error instanceof ResourceNotFoundError) return null;
    throw error;
  }
};

/** The survey as this distribution's link shows it: the link settings are the distribution's. */
const withLinkSettings = (survey: TLinkSurvey, distribution: TLinkEntryDistribution): TLinkSurvey => {
  const recaptcha = ZSurveyRecaptcha.safeParse(distribution.recaptcha);
  const metadata = ZSurveyMetadata.safeParse(distribution.metadata);
  return {
    ...survey,
    pin: distribution.pin,
    isVerifyEmailEnabled: distribution.isVerifyEmailEnabled,
    recaptcha: recaptcha.success ? recaptcha.data : null,
    metadata: metadata.success ? metadata.data : {},
  };
};

/**
 * Who may answer through this link. Single-use links made before distributions (`?suId=`) name the survey,
 * so only its Survey link takes them, and they are checked first: an invite-only Survey link still accepts
 * them until 7.0. Their check still reads the survey's `singleUse`, which keeps `isEncrypted`.
 */
const decideWhoMayAnswer = ({
  survey,
  distribution,
  suId,
  suToken,
  surface,
}: TLinkEntryFound & {
  suId?: string;
  suToken?: string;
  surface: TSingleUseLinkSurface;
}): { allowed: false } | { allowed: true; singleUseId?: string } => {
  if (distribution.isSurveyLink && survey.singleUse?.enabled) {
    return getLinkSurveySingleUseAccess({ survey, suId, suToken, surface });
  }
  return distribution.access === "invite_only" ? { allowed: false } : { allowed: true };
};

/**
 * The link entry decision: what `/s/{linkId}` shows (spec "Link routing"). The page, its metadata and the
 * PIN and verify-email routes all take the survey and its link settings from here. `suId` and `suToken` are
 * a single-use link's raw URL values.
 */
export const getLinkEntry = async ({
  linkId,
  suId,
  suToken,
  surface,
}: {
  linkId: string;
  suId?: string;
  suToken?: string;
  surface: TSingleUseLinkSurface;
}): Promise<TLinkEntry> => {
  const distribution = await findLinkDistribution(linkId);
  const storedSurvey = distribution ? await loadSurvey(distribution.surveyId) : null;
  if (!distribution || !storedSurvey || !isLinkSurveyServable(storedSurvey)) {
    return { decision: "not_found" };
  }

  const found = { survey: withLinkSettings(storedSurvey, distribution), distribution };
  const whoMayAnswer = decideWhoMayAnswer({ ...found, suId, suToken, surface });

  if (storedSurvey.status !== "inProgress") {
    return {
      ...found,
      decision: "inactive",
      status: storedSurvey.status,
      isScheduled: storedSurvey.status === "paused" && storedSurvey.publishOn !== null,
      namesSurvey: whoMayAnswer.allowed,
    };
  }
  if (distribution.status !== "active") {
    return {
      ...found,
      decision: "inactive",
      status: "paused",
      isScheduled: distribution.status === "draft",
      namesSurvey: whoMayAnswer.allowed,
    };
  }
  if (!whoMayAnswer.allowed) {
    return { ...found, decision: "link_invalid" };
  }

  return {
    ...found,
    decision: "allow",
    ...(whoMayAnswer.singleUseId && { singleUseId: whoMayAnswer.singleUseId }),
    gates: {
      pin: Boolean(found.survey.pin),
      verifyEmail: found.survey.isVerifyEmailEnabled,
      recaptcha: found.survey.recaptcha?.enabled === true,
    },
  };
};

/**
 * The link page's one resolution per request: its metadata and body both ask, with the same single-use
 * link. Primitive arguments only, because `cache` compares them by identity.
 */
export const getLinkPageEntry = reactCache(
  (linkId: string, suId: string | undefined, suToken: string | undefined): Promise<TLinkEntry> =>
    getLinkEntry({ linkId, suId, suToken, surface: "link_page" })
);

/**
 * Where a pretty URL leads: the address of the Link that owns the slug, or `null` when there is none or
 * the page wouldn't serve its survey, so the slug doesn't give its survey away (ENG-4032).
 */
export const getLinkPathForSlug = async (slug: string): Promise<string | null> => {
  const distribution = await prisma.distribution.findUnique({
    where: { slug },
    select: {
      id: true,
      surveyId: true,
      isSurveyLink: true,
      survey: { select: { type: true, status: true, archivedAt: true } },
    },
  });
  if (!distribution || !isLinkSurveyServable(distribution.survey)) return null;
  return getSurveyLinkPath(getDistributionLinkId(distribution));
};

/**
 * Whether the Survey link of a survey is closed, for the pages that open it without a link ID: a personal
 * link (`/c/`). A draft Survey link is "not open yet" (scheduled), a paused or archived one is paused, as on
 * `/s/`; `null` while it is active, or when the survey has none (an app survey).
 */
export const getSurveyLinkPause = async (surveyId: string): Promise<{ isScheduled: boolean } | null> => {
  const surveyLink = await prisma.distribution.findFirst({
    where: { surveyId, isSurveyLink: true },
    select: { status: true },
  });
  if (!surveyLink || surveyLink.status === "active") return null;
  return { isScheduled: surveyLink.status === "draft" };
};
