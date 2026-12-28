import "server-only";
import type {
  TPopupItemPayload,
  TPopupOpenerPayload,
  TPopupPayload,
  TPopupSectionPayload,
} from "@formbricks/creatives";
import type { Prisma } from "@formbricks/database/prisma";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TSurveyRendererLook } from "@formbricks/types/formbricks-surveys";
import { resolveStorageUrl, resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { BANNER_LIKE_CREATIVE_TYPES, parseCreativeTypedGroups } from "./creative";
import {
  type TCreativeDeliveryContext,
  type TDeliveredCreativeRow,
  compileAppliedCustomCss,
  getDeliverableCreativesWhere,
  getDeliveredDestination,
  getVisitorLanguageCodes,
  toBannerLikeFields,
  toDeliveredBase,
  warnInvalidStoredJson,
} from "./delivery";
import {
  type TPopupSection,
  getPopupClosesOnClickOutside,
  getPopupHeldSurveyId,
  popupHasButton,
  popupHasSurveyItem,
  storedPopupHasItem,
} from "./popup";
import { getPopupLook } from "./popup-look";
import { getPopupLabels } from "./visitor-labels";

/**
 * Pop-ups in the Targeting list's `data.popups` (ADR 0108): which ones the web shell gets, and in what
 * shape (`TPopupPayload` in `@formbricks/creatives`). Never in `data.creatives` and never in
 * `/environment`: the old script and every released copy would draw a Pop-up as a banner. Like the other
 * creatives, only what can't change within the SDK's hour is decided here; start times, Show when, the
 * share of visitors and the held survey's Display options are the SDK's.
 */

/** The newest deliverable Pop-ups a page can get, started or not: the SDK applies start times itself. */
export { MAX_DELIVERED_CREATIVES as MAX_DELIVERED_POPUPS } from "./delivery";

const languagesSelect = {
  select: { default: true, enabled: true, language: { select: { code: true, alias: true } } },
} as const;

export const deliveredPopupSelect = {
  id: true,
  createdAt: true,
  content: true,
  styling: true,
  // The survey the Survey item holds, or the one the Button opens; which one is told by the content.
  surveyId: true,
  linkUrl: true,
  brandKitId: true,
  showOn: true,
  showConditions: true,
  displayPercentage: true,
  startAt: true,
  endAt: true,
  autoSelectLanguage: true,
  delaySeconds: true,
  // The Pop-up's own kit (ADR 0109): its frame, its survey's look and its "Brand kit logo" Images.
  brandKit: { select: { id: true, styling: true, logo: true, customCss: true } },
  survey: { select: { type: true, languages: languagesSelect } },
  triggers: { select: { actionClass: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
  languages: { ...languagesSelect, orderBy: { default: "desc" } },
} satisfies Prisma.CreativeSelect;

export type TDeliveredPopupRow = Prisma.CreativeGetPayload<{ select: typeof deliveredPopupSelect }>;

/**
 * Deliverable Pop-ups: published, not paused, closed or archived, end time not passed, and the survey
 * they hold, or the one their Button opens, Active. Started or not, and also those that only a creative
 * opens (`showOn: "creative"`), which the SDK never opens on its own.
 */
export const getDeliverablePopupsWhere = (now: Date): Prisma.CreativeWhereInput => ({
  ...getDeliverableCreativesWhere(now),
  type: "popup",
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The kit logo's absolute URL, or `null` when the kit has none. */
const getKitLogoUrl = (logo: unknown): string | null =>
  isRecord(logo) && typeof logo.url === "string" && logo.url ? resolveStorageUrl(logo.url) : null;

/** The kit logo's background colour, as the survey card draws it behind the logo; `null` for none. */
const getKitLogoBackground = (logo: unknown): string | null =>
  isRecord(logo) && typeof logo.bgColor === "string" ? logo.bgColor : null;

/** Content items as delivered: absolute image URLs, and a "Brand kit logo" Image left out without a logo. */
const toItemPayloads = (items: TPopupSection["items"], logoUrl: string | null): TPopupItemPayload[] =>
  items.flatMap((item): TPopupItemPayload[] => {
    switch (item.type) {
      case "image": {
        if (item.source === "brandKitLogo") {
          return logoUrl
            ? [{ id: item.id, type: "image", url: logoUrl, width: item.width, alt: item.alt, logo: true }]
            : [];
        }
        const url = resolveStorageUrl(item.url);
        return url ? [{ id: item.id, type: "image", url, width: item.width, alt: item.alt }] : [];
      }
      case "survey":
        // Its survey travels in `survey`; the item only says where it shows.
        return [{ id: item.id, type: "survey" }];
      default:
        return [item];
    }
  });

const toSectionPayloads = (sections: TPopupSection[], logoUrl: string | null): TPopupSectionPayload[] =>
  sections.map(({ background, items, ...section }) => ({
    ...section,
    background:
      background.type === "photo" ? { ...background, url: resolveStorageUrl(background.url) } : background,
    items: toItemPayloads(items, logoUrl),
  }));

/** What building every Pop-up of one list shares: the compiled CSS of each kit, compiled once. */
interface TPopupDeliveryContext extends TCreativeDeliveryContext {
  kitCss: Map<string, TSurveyRendererLook["customCss"]>;
}

/**
 * One Pop-up as the web shell gets it, or `null` when it could never show: stored JSON that no longer fits
 * its type, a Survey item without its survey (or holding one that is no app survey), a Button with
 * nothing to open, or shown on an action but with none.
 */
const toPopupPayload = async (
  row: TDeliveredPopupRow,
  { publicDomain, defaultKitStyling, kitCss }: TPopupDeliveryContext
): Promise<TPopupPayload | null> => {
  const groups = parseCreativeTypedGroups({ ...row, type: "popup" });
  if (groups?.type !== "popup") {
    warnInvalidStoredJson(row.id);
    return null;
  }
  const { content, styling } = groups;

  const heldSurveyId = getPopupHeldSurveyId(content);
  const hasButton = popupHasButton(content);
  const destination = hasButton ? getDeliveredDestination(row, publicDomain) : null;
  // A survey runs inside a Pop-up only as the website survey it is: the write rules hold it to one.
  if (heldSurveyId !== null && row.survey?.type !== "app") return null;
  const opensSurveyHere =
    heldSurveyId !== null || (destination?.type === "survey" && destination.opensAs === "popup");
  const base = toDeliveredBase(row, {
    needsDestination: hasButton || popupHasSurveyItem(content),
    hasDestination: hasButton ? destination !== null : heldSurveyId !== null,
    surveyLanguages: opensSurveyHere ? (row.survey?.languages ?? null) : null,
  });
  if (!base) return null;

  const sections = toSectionPayloads(content.sections, getKitLogoUrl(row.brandKit?.logo));
  // The same look the editor preview computes (`popup-look.ts`), so the site matches the preview.
  const { style, surveyStyling } = getPopupLook({
    styling,
    kitStyling:
      (row.brandKit?.styling as TCreativeDeliveryContext["defaultKitStyling"]) ?? defaultKitStyling ?? {},
    sections,
    customCss: await compileAppliedCustomCss("popup", styling.theme),
    logoBackground: getKitLogoBackground(row.brandKit?.logo),
  });

  return {
    ...base,
    type: "popup",
    content: { sections },
    accessibleName: content.accessibleName,
    labels: await getPopupLabels(getVisitorLanguageCodes(base.languages)),
    style,
    survey:
      heldSurveyId === null
        ? null
        : {
            surveyId: heldSurveyId,
            // The Pop-up kit's theme and CSS, never the survey's own kit or styling (ADR 0107).
            look: {
              styling: resolveStorageUrlsInObject(surveyStyling),
              customCss: (row.brandKit && kitCss.get(row.brandKit.id)) ?? null,
            },
          },
    delaySeconds: row.delaySeconds ?? 0,
    showOn: row.showOn,
    closeOnClickOutside: getPopupClosesOnClickOutside(styling),
    destination,
  };
};

/** The list's `popups`, in row order (newest first), without the ones that could never show. */
export const toPopupPayloads = async (
  rows: readonly TDeliveredPopupRow[],
  context: TCreativeDeliveryContext
): Promise<TPopupPayload[]> => {
  // Each kit a held survey wears is compiled once, however many Pop-ups use it.
  const kits = new Map(
    rows.flatMap(({ brandKit, content }) =>
      brandKit && storedPopupHasItem(content, "survey")
        ? [[brandKit.id, { id: brandKit.id, customCss: brandKit.customCss as TCustomCssStored | null }]]
        : []
    )
  );
  const { kits: kitCss } =
    kits.size > 0
      ? await resolveRespondentCustomCss({
          workspaceCustomCss: null,
          allowStyleOverwrite: undefined,
          surveys: [],
          kits: [...kits.values()],
        })
      : { kits: new Map<string, TSurveyRendererLook["customCss"]>() };

  return (await Promise.all(rows.map((row) => toPopupPayload(row, { ...context, kitCss })))).filter(
    (popup): popup is TPopupPayload => popup !== null
  );
};

/**
 * The app surveys the list's Pop-ups need, which the list must therefore carry: the survey each one holds,
 * and the one each Button opens in the website survey card. The SDK skips a Pop-up whose survey is missing.
 */
export const getSurveyIdsOfPopups = (popups: readonly TPopupPayload[]): string[] => [
  ...new Set(
    popups.flatMap(({ survey, destination }) => {
      if (survey) return [survey.surveyId];
      return destination?.type === "survey" && destination.opensAs === "popup" ? [destination.surveyId] : [];
    })
  ),
];

/**
 * Deliverable openers: feedback buttons and banners that open a Pop-up, under today's rules and only while
 * that Pop-up is deliverable. Started or not, as `popups`: the SDK applies start times. Only in
 * `data.popupOpeners`: no released script knows a Pop-up Destination (ADR 0108).
 */
export const getDeliverablePopupOpenersWhere = (now: Date): Prisma.CreativeWhereInput => ({
  ...getDeliverableCreativesWhere(now),
  type: { in: [...BANNER_LIKE_CREATIVE_TYPES] },
  popup: { is: getDeliverablePopupsWhere(now) },
});

/**
 * The list's `popupOpeners`, in row order (newest first): each opener whose Pop-up made it into `popups`
 * (one left out there, or past its cap, would open nothing), carrying the languages of the survey that
 * Pop-up holds, so it hides where the survey would be skipped.
 */
export const toPopupOpenerPayloads = async (
  rows: readonly TDeliveredCreativeRow[],
  popups: readonly TPopupPayload[],
  context: TCreativeDeliveryContext
): Promise<TPopupOpenerPayload[]> => {
  const openers = await Promise.all(
    rows.map(async (row): Promise<TPopupOpenerPayload | null> => {
      const popup = popups.find(({ id }) => id === row.popupId);
      if (!popup) return null;
      const fields = await toBannerLikeFields(row, context, { hasDestination: true, surveyLanguages: null });
      return (
        fields && {
          ...fields,
          // A Pop-up's `surveyLanguageMatch` is its held survey's when it holds one.
          surveyLanguageMatch: popup.survey ? popup.surveyLanguageMatch : null,
          destination: { type: "popup", popupId: popup.id },
        }
      );
    })
  );
  return openers.filter((opener): opener is TPopupOpenerPayload => opener !== null);
};
