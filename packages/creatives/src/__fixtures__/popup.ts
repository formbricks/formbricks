import type {
  TCreativeLanguage,
  TLanguageMatch,
  TPopupPayload,
  TPopupSectionView,
  TPopupStyle,
  TPopupView,
} from "../types";

/** Test data for the Pop-up's resolve and render tests. */

/** A look whose every value is distinct, so each assertion can only pass on the right field. */
export const POPUP_STYLE: TPopupStyle = {
  width: 480,
  overlay: "rgba(49,65,88,0.8)",
  frame: {
    light: { backgroundColor: "#fefefe", textColor: "#0f172a", borderColor: null },
    dark: { backgroundColor: "#0b1120", textColor: "#f8fafc", borderColor: "#334155" },
    borderRadius: 16,
    padding: { desktop: 24, phone: 16 },
  },
  headline: { light: "#1e2a5a", dark: "#e2e8f0", fontSize: 26, fontWeight: 700 },
  text: { light: "#334155", dark: "#cbd5e1", fontSize: 15, fontWeight: 400 },
  button: {
    light: { backgroundColor: "#0f766e", textColor: "#ffffff", borderColor: null },
    dark: { backgroundColor: "#14b8a6", textColor: "#042f2e", borderColor: null },
    desktop: { fontSize: 16, paddingX: 18, paddingY: 10 },
    phone: { fontSize: 17, paddingX: 20, paddingY: 13 },
    borderRadius: 9999,
    fontWeight: 600,
  },
  pageFont: false,
  customCss: null,
};

const language = (code: string, isDefault = false): TCreativeLanguage => ({
  default: isDefault,
  enabled: true,
  language: { code, alias: null },
});

/** `en-US` (default) and `es-US`, as the server precomputes them. */
export const EN_ES: TLanguageMatch = {
  keys: { "en-us": "default", en: "default", "es-us": "es-US", es: "es-US" },
  bases: { en: "default", es: "es-US" },
};

/** The Medicare-style Pop-up: a photo header with logo, headline and text, then the survey. */
export const popupPayload = (overrides: Partial<TPopupPayload> = {}): TPopupPayload => ({
  id: "popup-1",
  type: "popup",
  defaultLanguage: "en-US",
  languages: [language("en-US", true), language("es-US")],
  languageMatch: EN_ES,
  surveyLanguageMatch: EN_ES,
  autoSelectLanguage: false,
  content: {
    sections: [
      {
        id: "header",
        background: { type: "photo", url: "https://app.test/storage/w/public/header.jpg" },
        contentPosition: "left",
        contentBackground: null,
        items: [
          {
            id: "logo",
            type: "image",
            url: "https://app.test/storage/w/public/logo.png",
            width: "small",
            alt: { "en-US": "CareCompass", "es-US": "CareCompass (es)" },
          },
          {
            id: "headline",
            type: "headline",
            text: { "en-US": "Open Enrollment is Oct. 15 – Dec. 7", "es-US": "La inscripción abierta" },
          },
          {
            id: "text",
            type: "text",
            text: {
              "en-US": [{ text: "Get updates, " }, { text: "straight to your inbox", bold: true }],
              "es-US": [{ text: "  " }],
            },
          },
        ],
      },
      {
        id: "form",
        background: { type: "none" },
        contentPosition: "middle",
        contentBackground: null,
        items: [{ id: "survey", type: "survey" }],
      },
    ],
  },
  accessibleName: { "en-US": "Sign up for reminders" },
  labels: { close: { "en-US": "Close", "es-US": "Cerrar" } },
  style: POPUP_STYLE,
  survey: { surveyId: "survey-1", look: { styling: {}, customCss: null } },
  delaySeconds: 0,
  showOn: "pageView",
  triggers: [],
  conditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  closeOnClickOutside: true,
  destination: null,
  ...overrides,
});

export const section = (overrides: Partial<TPopupSectionView> = {}): TPopupSectionView => ({
  id: "section",
  background: { type: "none" },
  contentPosition: "middle",
  contentBackground: null,
  items: [],
  ...overrides,
});

/** A Pop-up as `renderPopup` takes it: one photo header and the survey below. */
export const popupView = (overrides: Partial<TPopupView> = {}): TPopupView => ({
  id: "popup-1",
  type: "popup",
  sections: [
    section({
      id: "header",
      background: { type: "photo", url: "https://app.test/header.jpg" },
      contentPosition: "left",
      items: [
        { id: "logo", type: "image", url: "https://app.test/logo.png", width: "small", alt: "CareCompass" },
        { id: "headline", type: "headline", text: "Open Enrollment is Oct. 15 – Dec. 7" },
        { id: "text", type: "text", runs: [{ text: "Get updates" }] },
      ],
    }),
    section({ id: "form", items: [{ id: "survey", type: "survey" }] }),
  ],
  accessibleName: "Sign up for reminders",
  closeLabel: "Close",
  style: POPUP_STYLE,
  closeOnClickOutside: true,
  survey: { surveyId: "survey-1", look: { styling: {}, customCss: null } },
  destination: null,
  ...overrides,
});
