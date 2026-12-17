import "server-only";
import type {
  TCreativeLanguage,
  TPopupColor,
  TPopupItemPayload,
  TPopupPayload,
  TPopupSectionPayload,
  TPopupStyle,
} from "@formbricks/creatives";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ensureReadable, normalizeHex } from "@formbricks/types/colors";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { resolveDarkColors } from "@formbricks/types/dark-palette";
import type { TSurveyRendererLook } from "@formbricks/types/formbricks-surveys";
import { ZShowConditions } from "@formbricks/types/show-conditions";
import type { TStylingColor } from "@formbricks/types/styling";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import { resolveStorageUrl, resolveStorageUrlsInObject } from "@/modules/storage/utils";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { parseCreativeTypedGroups } from "./creative";
import { compileCreativeCustomCss } from "./custom-css";
import {
  MAX_DELIVERED_CREATIVES,
  type TCreativeDeliveryContext,
  getDeliverableCreativesWhere,
  getDeliveredDestination,
} from "./delivery";
import { getCreativeDeliveryGap } from "./display-status";
import { buildLanguageMatch } from "./language-match";
import {
  type TPopupSection,
  getPopupHeldSurveyId,
  popupHasButton,
  popupHasSurveyItem,
  storedPopupHasItem,
} from "./popup";
import { type TWorkspaceStylingInput, getAppliedCustomCssSource, getPopupStyle } from "./style";
import { getPopupLabels } from "./visitor-labels";

/**
 * Pop-ups in the Targeting list's `data.popups` (ADR 0107): which ones the web shell gets, and in what
 * shape (`TPopupPayload` in `@formbricks/creatives`). Never in `data.creatives` and never in
 * `/environment`: the old script and every released copy would draw a Pop-up as a banner. Like the other
 * creatives, only what can't change within the SDK's hour is decided here; start times, Show when, the
 * share of visitors and the held survey's Display options are the SDK's.
 */

/** The newest deliverable Pop-ups a page can get, started or not: the SDK applies start times itself. */
export const MAX_DELIVERED_POPUPS = MAX_DELIVERED_CREATIVES;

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
  // The Pop-up's own kit (ADR 0108): its frame, its survey's look and its "Brand kit logo" Images.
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

/** Content items as delivered: absolute image URLs, and a "Brand kit logo" Image left out without a logo. */
const toItemPayloads = (items: TPopupSection["items"], logoUrl: string | null): TPopupItemPayload[] =>
  items.flatMap((item): TPopupItemPayload[] => {
    switch (item.type) {
      case "image": {
        const url = item.source === "brandKitLogo" ? logoUrl : resolveStorageUrl(item.url);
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

/** The question text colours that sit straight on the Pop-up, since the embedded survey draws no card. */
const SURVEY_TEXT_KEYS = [
  "elementHeadlineColor",
  "elementDescriptionColor",
  "elementUpperLabelColor",
] as const;

const toPair = (color: TPopupColor): { light: string; dark: string } => ({
  light: color.light,
  dark: color.dark ?? color.light,
});

/**
 * What the held survey's questions sit on, light and dark: the content background of its Section, else the
 * Section's colour, else the frame. `null` on a Section photo without a content background: a photo's
 * colours are unknown here, so the kit's are kept.
 */
const getSurveySurface = (
  sections: TPopupSectionPayload[],
  frame: TPopupStyle["frame"]
): { light: string; dark: string } | null => {
  const section = sections.find(({ items }) => items.some(({ type }) => type === "survey"));
  if (!section) return null;
  if (section.contentBackground) return toPair(section.contentBackground);
  if (section.background.type === "color") return toPair(section.background.color);
  if (section.background.type === "photo") return null;
  return { light: frame.light.backgroundColor, dark: frame.dark.backgroundColor };
};

/**
 * The kit's theme fitted to what the survey sits on inside the Pop-up. The embedded survey is transparent,
 * so its card colour becomes that surface (what the renderer derives from the card then matches it), and
 * each question text colour is nudged, keeping its hue, until it reads on it (WCAG AA), in light and dark.
 */
export const fitSurveyStylingToSurface = (
  kitStyling: TWorkspaceStylingInput,
  surface: { light: string; dark: string } | null
): TWorkspaceStylingInput => {
  if (!surface) return kitStyling;
  const styling = sanitizeThemeStyling(kitStyling);
  const dark = resolveDarkColors(styling);
  const fitted: TWorkspaceStylingInput = { ...kitStyling, cardBackgroundColor: { ...surface } };
  for (const key of SURVEY_TEXT_KEYS) {
    const stored: TStylingColor | null | undefined = styling[key];
    const light = normalizeHex(stored?.light ?? STYLE_DEFAULTS[key]?.light ?? "");
    if (!light) continue;
    fitted[key] = {
      light: ensureReadable(light, surface.light),
      dark: ensureReadable(normalizeHex(dark[key] ?? "") ?? light, surface.dark),
    };
  }
  return fitted;
};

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
  const conditions = ZShowConditions.safeParse(row.showConditions ?? null);
  if (groups?.type !== "popup" || !conditions.success) {
    logger.warn({ creativeId: row.id }, "Pop-up left out of the Targeting list: stored JSON is invalid");
    return null;
  }
  const { content, styling } = groups;

  const heldSurveyId = getPopupHeldSurveyId(content);
  const hasButton = popupHasButton(content);
  const destination = hasButton ? getDeliveredDestination(row, publicDomain) : null;
  const triggers = row.triggers.map(({ actionClass }) => actionClass.name);
  const deliveryGap = getCreativeDeliveryGap({
    needsDestination: hasButton || popupHasSurveyItem(content),
    hasDestination: hasButton ? destination !== null : heldSurveyId !== null,
    showOn: row.showOn,
    triggerCount: triggers.length,
  });
  // A survey runs inside a Pop-up only as the website survey it is: the write rules hold it to one.
  if (deliveryGap || (heldSurveyId !== null && row.survey?.type !== "app")) return null;

  const kitStyling = row.brandKit?.styling ?? defaultKitStyling ?? {};
  const customCssSource = getAppliedCustomCssSource(styling.theme);
  const customCss = customCssSource ? await compileCreativeCustomCss("popup", customCssSource) : null;
  const style = getPopupStyle(styling, kitStyling, customCss);
  const sections = toSectionPayloads(content.sections, getKitLogoUrl(row.brandKit?.logo));

  const languages: TCreativeLanguage[] = row.languages;
  // In every language a visitor can get: the default and the enabled ones.
  const visitorLanguages = languages.filter((language) => language.default || language.enabled);
  const surveyLanguages =
    heldSurveyId !== null || (destination?.type === "survey" && destination.opensAs === "popup")
      ? row.survey?.languages
      : undefined;

  return {
    id: row.id,
    type: "popup",
    defaultLanguage: languages.find((language) => language.default)?.language.code ?? "en-US",
    languages,
    languageMatch: buildLanguageMatch(languages),
    surveyLanguageMatch: surveyLanguages ? buildLanguageMatch(surveyLanguages) : null,
    // The Pop-up's own "Use browser language by default"; never chosen is off, as on surveys.
    autoSelectLanguage: row.autoSelectLanguage ?? false,
    content: { sections },
    accessibleName: content.accessibleName,
    labels: await getPopupLabels(visitorLanguages.map(({ language }) => language.code)),
    style,
    survey:
      heldSurveyId === null
        ? null
        : {
            surveyId: heldSurveyId,
            // The Pop-up kit's theme and CSS, never the survey's own kit or styling (ADR 0106).
            look: {
              styling: resolveStorageUrlsInObject(
                fitSurveyStylingToSurface(kitStyling, getSurveySurface(sections, style.frame))
              ),
              customCss: (row.brandKit && kitCss.get(row.brandKit.id)) ?? null,
            },
          },
    delaySeconds: row.delaySeconds ?? 0,
    showOn: row.showOn,
    triggers,
    conditions: conditions.data,
    displayPercentage: row.displayPercentage,
    startAt: row.startAt?.toISOString() ?? null,
    endAt: row.endAt?.toISOString() ?? null,
    closeOnClickOutside: styling.overlay !== "none" && styling.closeOnClickOutside,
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
