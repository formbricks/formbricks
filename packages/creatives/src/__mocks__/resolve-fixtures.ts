import { type TResolveInput, resolve } from "../resolve";
import { DEFAULT_CREATIVE_STYLE } from "../style";
import type { TBannerPayload, TCreativeLanguage, TFeedbackButtonPayload, TLanguageMatch } from "../types";

export const NOW = Date.parse("2026-10-20T02:00:00.000Z");

export const language = (
  code: string,
  { isDefault = false, enabled = true, alias = null as string | null } = {}
) => ({ default: isDefault, enabled, language: { code, alias } }) satisfies TCreativeLanguage;

/** One language: it is always the one shown. */
const SINGLE: TLanguageMatch = { keys: {}, bases: {} };

/** `en-US` (default) and `de-DE`, as the server precomputes them (`buildLanguageMatch` in apps/web). */
export const EN_DE: TLanguageMatch = {
  keys: { "en-us": "default", en: "default", "de-de": "de-DE", de: "de-DE" },
  bases: { en: "default", de: "de-DE" },
};

export const button = (overrides: Partial<TFeedbackButtonPayload> = {}): TFeedbackButtonPayload => ({
  id: "button-1",
  type: "feedbackButton",
  defaultLanguage: "en-US",
  languages: [language("en-US", { isDefault: true }), language("de-DE")],
  languageMatch: EN_DE,
  surveyLanguageMatch: SINGLE,
  autoSelectLanguage: false,
  style: DEFAULT_CREATIVE_STYLE,
  content: { label: { "en-US": "Feedback", "de-DE": "Feedback geben" }, icon: null },
  position: { desktop: { edge: "right", offset: 50 }, phone: null },
  destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" },
  showOn: "pageView",
  triggers: [],
  conditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  ...overrides,
});

export const banner = (overrides: Partial<TBannerPayload> = {}): TBannerPayload => ({
  id: "banner-1",
  type: "banner",
  defaultLanguage: "en-US",
  languages: [language("en-US", { isDefault: true })],
  languageMatch: SINGLE,
  surveyLanguageMatch: null,
  autoSelectLanguage: false,
  style: DEFAULT_CREATIVE_STYLE,
  content: {
    message: { "en-US": [{ text: "Maintenance tonight. " }, { text: "Details", href: "/maintenance" }] },
    button: null,
    dismissible: true,
    accessibleName: null,
  },
  labels: { siteNotice: { "en-US": "Site notice" }, dismiss: { "en-US": "Dismiss" } },
  position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
  destination: null,
  showOn: "pageView",
  triggers: [],
  conditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  ...overrides,
});

export const input = (overrides: Partial<TResolveInput> = {}): TResolveInput => ({
  creatives: [button()],
  surveys: [{ id: "survey-1" }],
  page: { now: NOW },
  getShareRoll: () => 0,
  ...overrides,
});

export const shownIds = (result: ReturnType<typeof resolve>): string[] =>
  result.creatives.map(({ id }) => id);
