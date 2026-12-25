import "server-only";
import type {
  TCreativeCustomCss,
  TCreativeDestination,
  TCreativeLanguage,
  TCreativePayload,
} from "@formbricks/creatives";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZShowConditions } from "@formbricks/types/show-conditions";
import { getSurveyLinkUrl } from "@/modules/survey/lib/survey-link";
import {
  BANNER_LIKE_CREATIVE_TYPES,
  type TCreativeType,
  needsDestination,
  parseCreativeTypedGroups,
} from "./creative";
import { compileCreativeCustomCss } from "./custom-css";
import { getCreativeDeliveryGap } from "./display-status";
import { buildLanguageMatch } from "./language-match";
import { type TWorkspaceStylingInput, getAppliedCustomCssSource, getCreativeStyle } from "./style";
import { getBannerLabels } from "./visitor-labels";

/**
 * Creatives in the environment payload (ENG-3994): which ones the SDK gets, and in what shape (the
 * `TCreativePayload` contract in `@formbricks/creatives`). The payload is cached for a minute, so only
 * what can't change within the SDK's own hour is decided here; start times, Show when and the share of
 * visitors are the SDK's to decide.
 */

/** The newest deliverable creatives a page can get; far above what a workspace runs at once. */
export const MAX_DELIVERED_CREATIVES = 100;

export const deliveredCreativeSelect = {
  id: true,
  // Orders the payload newest first: the SDK stacks banners in payload order.
  createdAt: true,
  type: true,
  content: true,
  styling: true,
  surveyId: true,
  linkUrl: true,
  popupId: true,
  showOn: true,
  showConditions: true,
  displayPercentage: true,
  startAt: true,
  endAt: true,
  autoSelectLanguage: true,
  survey: {
    select: {
      type: true,
      // The creative's default look is its Destination survey's kit, read live (ENG-7665).
      brandKit: { select: { styling: true } },
      // For the popup survey's language skip, precomputed for the page (`surveyLanguageMatch`).
      languages: {
        select: { default: true, enabled: true, language: { select: { code: true, alias: true } } },
      },
    },
  },
  triggers: { select: { actionClass: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
  languages: {
    select: { default: true, enabled: true, language: { select: { code: true, alias: true } } },
    orderBy: { default: "desc" },
  },
} satisfies Prisma.CreativeSelect;

export type TDeliveredCreativeRow = Prisma.CreativeGetPayload<{ select: typeof deliveredCreativeSelect }>;

/**
 * Published and left on by its author (not paused, closed or archived), not past its end time, and —
 * when it opens a survey — that survey is Active. A creative Paused with its survey is left out until the
 * survey resumes, like a paused survey.
 */
export const getDeliverableCreativesWhere = (now: Date): Prisma.CreativeWhereInput => ({
  status: "inProgress",
  archivedAt: null,
  AND: [
    { OR: [{ endAt: null }, { endAt: { gt: now } }] },
    { OR: [{ surveyId: null }, { survey: { is: { status: "inProgress", archivedAt: null } } }] },
  ],
});

/**
 * What `creatives` may carry at all (ADR 0108): feedback buttons and banners that open no Pop-up. Every
 * website script released so far draws any creative that is not a feedback button as a banner, and none
 * knows a Pop-up Destination, so a Pop-up, or a creative that opens one, must never be in this list.
 */
const creativesListWhere = {
  type: { in: [...BANNER_LIKE_CREATIVE_TYPES] },
  popupId: null,
} satisfies Prisma.CreativeWhereInput;

/** Deliverable and already started (or with no start): it can show now. */
export const getCreativesShowingNowWhere = (now: Date): Prisma.CreativeWhereInput => ({
  ...getDeliverableCreativesWhere(now),
  ...creativesListWhere,
  OR: [{ startAt: null }, { startAt: { lte: now } }],
});

/** Deliverable but scheduled to start later. */
export const getUpcomingCreativesWhere = (now: Date): Prisma.CreativeWhereInput => ({
  ...getDeliverableCreativesWhere(now),
  ...creativesListWhere,
  startAt: { gt: now },
});

/** What a creative, or a Pop-up's Button, opens: its survey, else its link, else nothing. */
export const getDeliveredDestination = (
  row: Pick<TDeliveredCreativeRow, "surveyId" | "linkUrl"> & { survey: { type: string } | null },
  publicDomain: string
): TCreativeDestination | null => {
  if (row.surveyId) {
    // A link survey opens its public link; the SDK adds `?creativeId=` when it opens it.
    return row.survey?.type === "link"
      ? {
          type: "survey",
          surveyId: row.surveyId,
          opensAs: "newTab",
          url: getSurveyLinkUrl(publicDomain, row.surveyId),
        }
      : { type: "survey", surveyId: row.surveyId, opensAs: "popup" };
  }
  if (row.linkUrl) return { type: "link", url: row.linkUrl };
  return null;
};

/** What every creative of one workspace's payload is built with. */
export interface TCreativeDeliveryContext {
  publicDomain: string;
  /**
   * The Workspace default kit's styling: the default look of a creative that opens no survey (a link,
   * or no Destination). One that opens a survey starts from that survey's kit instead (ENG-7665).
   */
  defaultKitStyling: TWorkspaceStylingInput | null | undefined;
}

/** What every delivered creative, Pop-ups included, carries the same way. */
export type TDeliveredBase = Pick<
  TCreativePayload,
  | "id"
  | "defaultLanguage"
  | "languages"
  | "languageMatch"
  | "surveyLanguageMatch"
  | "autoSelectLanguage"
  | "triggers"
  | "conditions"
  | "displayPercentage"
  | "startAt"
  | "endAt"
>;

/** The row fields `toDeliveredBase` reads; a Pop-up's row has them too. */
type TDeliveredBaseRow = Pick<
  TDeliveredCreativeRow,
  | "id"
  | "showOn"
  | "showConditions"
  | "triggers"
  | "languages"
  | "autoSelectLanguage"
  | "displayPercentage"
  | "startAt"
  | "endAt"
>;

export const warnInvalidStoredJson = (creativeId: string): void => {
  logger.warn({ creativeId }, "Creative left out of the SDK payload: stored JSON is invalid");
};

/**
 * The fields every creative shares, or `null` when it could never show: Show when that no longer fits
 * its schema, nothing to open when it needs something (a Destination, or the survey a Pop-up holds),
 * or shown on an action but with none. `surveyLanguages` are those of the survey it opens in the
 * website survey card (or holds): a visitor whose language that survey lacks doesn't get it.
 */
export const toDeliveredBase = (
  row: TDeliveredBaseRow,
  {
    needsDestination: needs,
    hasDestination,
    surveyLanguages,
  }: {
    needsDestination: boolean;
    hasDestination: boolean;
    surveyLanguages: TCreativeLanguage[] | null;
  }
): TDeliveredBase | null => {
  const conditions = ZShowConditions.safeParse(row.showConditions ?? null);
  if (!conditions.success) {
    warnInvalidStoredJson(row.id);
    return null;
  }
  const triggers = row.triggers.map(({ actionClass }) => actionClass.name);
  const gap = getCreativeDeliveryGap({
    needsDestination: needs,
    hasDestination,
    showOn: row.showOn,
    triggerCount: triggers.length,
  });
  if (gap) return null;

  const languages: TCreativeLanguage[] = row.languages;
  return {
    id: row.id,
    defaultLanguage: languages.find((language) => language.default)?.language.code ?? "en-US",
    languages,
    languageMatch: buildLanguageMatch(languages),
    surveyLanguageMatch: surveyLanguages ? buildLanguageMatch(surveyLanguages) : null,
    // The creative's own "Use browser language by default" (ENG-6871); never chosen is off, as on surveys.
    autoSelectLanguage: row.autoSelectLanguage ?? false,
    triggers,
    conditions: conditions.data,
    displayPercentage: row.displayPercentage,
    startAt: row.startAt?.toISOString() ?? null,
    endAt: row.endAt?.toISOString() ?? null,
  };
};

/** The language codes a visitor can get: the default and the enabled ones, for the words the SDK draws. */
export const getVisitorLanguageCodes = (languages: readonly TCreativeLanguage[]): string[] =>
  languages.filter((language) => language.default || language.enabled).map(({ language }) => language.code);

/** A creative's own Custom CSS, compiled, while its custom styles apply; `null` otherwise. */
export const compileAppliedCustomCss = async (
  type: TCreativeType,
  theme: Parameters<typeof getAppliedCustomCssSource>[0]
): Promise<TCreativeCustomCss | null> => {
  const source = getAppliedCustomCssSource(theme);
  return source ? compileCreativeCustomCss(type, source) : null;
};

/** A feedback button's or a banner's payload without its Destination, which the caller adds. */
type TBannerLikeFields = TCreativePayload extends infer TPayload
  ? TPayload extends TCreativePayload
    ? Omit<TPayload, "destination">
    : never
  : never;

/**
 * A feedback button or a banner as the SDK gets it, all but its Destination, or `null` when it could never
 * show (see `toDeliveredBase`), or its stored JSON no longer fits its type. Its look arrives computed
 * (`style`), with its own Custom CSS compiled for its shadow root. `hasDestination` is whether it opens
 * something; `surveyLanguages` those of a survey it opens in the website survey card.
 */
export const toBannerLikeFields = async (
  row: TDeliveredCreativeRow,
  { defaultKitStyling }: TCreativeDeliveryContext,
  {
    hasDestination,
    surveyLanguages,
  }: { hasDestination: boolean; surveyLanguages: TCreativeLanguage[] | null }
): Promise<TBannerLikeFields | null> => {
  // `creative` is a Pop-up's own Show on; nothing else is ever stored with it.
  if (row.showOn === "creative") return null;
  const { showOn } = row;
  const groups = parseCreativeTypedGroups(row);
  if (!groups || groups.type === "popup") {
    warnInvalidStoredJson(row.id);
    return null;
  }

  const base = toDeliveredBase(row, {
    needsDestination: needsDestination(groups),
    hasDestination,
    surveyLanguages,
  });
  if (!base) return null;

  const customCss = await compileAppliedCustomCss(groups.type, groups.styling.theme);
  const kitStyling = row.survey?.brandKit.styling as TCreativeDeliveryContext["defaultKitStyling"];
  const common = {
    ...base,
    style: getCreativeStyle(groups, kitStyling ?? defaultKitStyling, customCss),
    showOn,
  };

  if (groups.type === "feedbackButton") {
    return { ...common, type: "feedbackButton", content: groups.content, position: groups.styling.position };
  }
  return {
    ...common,
    type: "banner",
    content: groups.content,
    labels: await getBannerLabels(getVisitorLanguageCodes(base.languages)),
    position: groups.styling.position,
  };
};

/** One creative of `creatives`, or `null` when it could never show (see `toBannerLikeFields`). */
const toCreativePayload = async (
  row: TDeliveredCreativeRow,
  context: TCreativeDeliveryContext
): Promise<TCreativePayload | null> => {
  // Never in `creatives`, whatever the query read (see `creativesListWhere`).
  if (row.type === "popup" || row.popupId !== null) return null;
  const destination = getDeliveredDestination(row, context.publicDomain);
  const fields = await toBannerLikeFields(row, context, {
    hasDestination: destination !== null,
    surveyLanguages:
      destination?.type === "survey" && destination.opensAs === "popup" && row.survey
        ? row.survey.languages
        : null,
  });
  return fields && { ...fields, destination };
};

/** The payload's `creatives`, in row order, without the ones that could never show. */
export const toCreativePayloads = async (
  rows: readonly TDeliveredCreativeRow[],
  context: TCreativeDeliveryContext
): Promise<TCreativePayload[]> =>
  (await Promise.all(rows.map((row) => toCreativePayload(row, context)))).filter(
    (creative): creative is TCreativePayload => creative !== null
  );

/** The app surveys the payload's creatives open as a popup, which the payload must therefore carry. */
export const getPopupSurveyIds = (creatives: readonly TCreativePayload[]): string[] => [
  ...new Set(
    creatives.flatMap(({ destination }) =>
      destination?.type === "survey" && destination.opensAs === "popup" ? [destination.surveyId] : []
    )
  ),
];
