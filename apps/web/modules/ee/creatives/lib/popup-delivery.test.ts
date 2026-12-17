import { describe, expect, test, vi } from "vitest";
import { getContrastRatio } from "@formbricks/types/colors";
import { DEFAULT_POPUP_STYLING, type TPopupContent, toStoredPopupContent } from "./popup";
import {
  type TDeliveredPopupRow,
  fitSurveyStylingToSurface,
  getDeliverablePopupsWhere,
  getSurveyIdsOfPopups,
  toPopupPayloads,
} from "./popup-delivery";

/**
 * What reaches the Targeting list's `data.popups` (ADR 0107), and in what shape: the web shell draws it as
 * it comes, so the server resolves the look, the images and the labels here.
 */

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("./visitor-labels", () => ({
  getPopupLabels: vi.fn(async (codes: string[]) => ({
    close: Object.fromEntries(codes.map((code) => [code, `Close (${code})`])),
  })),
}));
vi.mock("./custom-css", () => ({
  compileCreativeCustomCss: vi.fn(async () => ({ light: ".fb-creative-popup{color:red!important}" })),
}));
vi.mock("@/modules/survey/link/lib/respondent-custom-css", () => ({
  resolveRespondentCustomCss: vi.fn(async ({ kits }: { kits: { id: string }[] }) => ({
    surveys: new Map(),
    kits: new Map(kits.map(({ id }) => [id, { light: `#fbjs .${id}{}` }])),
  })),
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrl: (url: string) =>
    url.startsWith("/storage/") ? `https://app.formbricks.test${url}` : url,
  resolveStorageUrlsInObject: (value: unknown) => value,
}));

const NOW = new Date("2026-12-17T12:00:00.000Z");
const CONTEXT = { publicDomain: "https://app.formbricks.test", defaultKitStyling: null };
const EN = { default: true, enabled: true, language: { code: "en-US", alias: null } };
const DE = { default: false, enabled: true, language: { code: "de-DE", alias: null } };
const SURVEY_ID = "clsv0000000000000000000001";
const KIT = {
  id: "clkit000000000000000000001",
  styling: { cardBackgroundColor: { light: "#ffffff" }, elementHeadlineColor: { light: "#1e2a5a" } },
  logo: null,
  customCss: { source: { light: ".x{}" }, light: ".x{}" },
};

const content = (items: TPopupContent["sections"][number]["items"], extra: Partial<TPopupContent> = {}) =>
  toStoredPopupContent({
    accessibleName: null,
    sections: [
      {
        id: "header",
        background: { type: "photo", url: "/storage/ws/public/header.jpg" },
        contentPosition: "left",
        contentBackground: null,
        items: [
          { id: "logo", type: "image", source: "brandKitLogo", url: null, width: "small", alt: null },
          {
            id: "photo",
            type: "image",
            source: "upload",
            url: "/storage/ws/public/p.png",
            width: "full",
            alt: { "en-US": "A photo" },
          },
          { id: "headline", type: "headline", text: { "en-US": "Join our beta" } },
        ],
      },
      { id: "body", background: { type: "none" }, contentPosition: "middle", contentBackground: null, items },
    ],
    ...extra,
  });

const row = (overrides: Partial<TDeliveredPopupRow> = {}): TDeliveredPopupRow => ({
  id: "clcr0000000000000000000001",
  createdAt: NOW,
  content: content([{ id: "survey", type: "survey", surveyId: SURVEY_ID }]),
  styling: DEFAULT_POPUP_STYLING,
  surveyId: SURVEY_ID,
  linkUrl: null,
  brandKitId: KIT.id,
  showOn: "pageView",
  showConditions: null,
  displayPercentage: 50,
  startAt: null,
  endAt: null,
  autoSelectLanguage: null,
  delaySeconds: 5,
  brandKit: KIT,
  survey: { type: "app", languages: [EN, DE] },
  triggers: [],
  languages: [EN, DE],
  ...overrides,
});

const buttonRow = (overrides: Partial<TDeliveredPopupRow> = {}) =>
  row({
    content: content([{ id: "button", type: "button", label: { "en-US": "Sign up" } }]),
    surveyId: null,
    linkUrl: "https://example.com/beta",
    survey: null,
    ...overrides,
  });

describe("getDeliverablePopupsWhere", () => {
  test("reads only Pop-ups that are published, running, not past their end, with an Active survey", () => {
    expect(getDeliverablePopupsWhere(NOW)).toMatchObject({
      type: "popup",
      status: "inProgress",
      archivedAt: null,
      AND: [
        { OR: [{ endAt: null }, { endAt: { gt: NOW } }] },
        { OR: [{ surveyId: null }, { survey: { is: { status: "inProgress", archivedAt: null } } }] },
      ],
    });
  });
});

describe("toPopupPayloads", () => {
  test("a Pop-up holding a survey arrives drawn from its own kit, with the survey's look and its rules", async () => {
    const [popup] = await toPopupPayloads([row()], CONTEXT);

    expect(popup).toMatchObject({
      id: "clcr0000000000000000000001",
      type: "popup",
      defaultLanguage: "en-US",
      labels: { close: { "en-US": "Close (en-US)", "de-DE": "Close (de-DE)" } },
      delaySeconds: 5,
      showOn: "pageView",
      displayPercentage: 50,
      closeOnClickOutside: true,
      destination: null,
    });
    expect(popup.style.frame.light.backgroundColor).toBe("#ffffff");
    expect(popup.style.overlay).toBe("rgba(49, 65, 88, 0.8)");
    expect(popup.survey?.surveyId).toBe(SURVEY_ID);
    expect(popup.survey?.look.customCss).toEqual({ light: `#fbjs .${KIT.id}{}` });
    expect(popup.surveyLanguageMatch?.keys).toMatchObject({ "de-de": "de-DE" });
    // The item only says where the survey shows: its id travels in `survey`.
    expect(popup.content.sections[1].items).toEqual([{ id: "survey", type: "survey" }]);
  });

  test("images arrive absolute, and a Brand kit logo Image whose kit has no logo is left out", async () => {
    const [popup] = await toPopupPayloads([row()], CONTEXT);
    const [header] = popup.content.sections;

    expect(header.background).toEqual({
      type: "photo",
      url: "https://app.formbricks.test/storage/ws/public/header.jpg",
    });
    expect(header.items.map(({ id }) => id)).toEqual(["photo", "headline"]);
    expect(header.items[0]).toEqual({
      id: "photo",
      type: "image",
      url: "https://app.formbricks.test/storage/ws/public/p.png",
      width: "full",
      alt: { "en-US": "A photo" },
    });
  });

  test("a Brand kit logo Image shows the kit's logo", async () => {
    const [popup] = await toPopupPayloads(
      [row({ brandKit: { ...KIT, logo: { url: "/storage/ws/public/logo.png" } } })],
      CONTEXT
    );

    expect(popup.content.sections[0].items[0]).toMatchObject({
      id: "logo",
      url: "https://app.formbricks.test/storage/ws/public/logo.png",
    });
  });

  test("a Button opens its link, or an app survey in the website survey card, which the list must carry", async () => {
    const [link, survey] = await toPopupPayloads(
      [
        buttonRow(),
        buttonRow({
          id: "clcr0000000000000000000002",
          surveyId: SURVEY_ID,
          linkUrl: null,
          survey: { type: "app", languages: [EN] },
        }),
      ],
      CONTEXT
    );

    expect(link).toMatchObject({
      survey: null,
      destination: { type: "link", url: "https://example.com/beta" },
    });
    expect(link.surveyLanguageMatch).toBeNull();
    expect(survey.destination).toEqual({ type: "survey", surveyId: SURVEY_ID, opensAs: "popup" });
    expect(getSurveyIdsOfPopups([link, survey])).toEqual([SURVEY_ID]);
  });

  test("the survey a Pop-up holds is one the list must carry", async () => {
    expect(getSurveyIdsOfPopups(await toPopupPayloads([row()], CONTEXT))).toEqual([SURVEY_ID]);
  });

  test("leaves out what could never show", async () => {
    const payloads = await toPopupPayloads(
      [
        // A Survey item whose survey is gone, or not a website survey.
        row({ id: "clcr0000000000000000000011", surveyId: null, survey: null }),
        row({ id: "clcr0000000000000000000012", survey: { type: "link", languages: [] } }),
        // A Button with nothing to open.
        buttonRow({ id: "clcr0000000000000000000013", linkUrl: null }),
        // Shown on an action, with none.
        row({ id: "clcr0000000000000000000014", showOn: "action", triggers: [] }),
        // Stored JSON that no longer fits.
        row({ id: "clcr0000000000000000000015", content: { sections: "broken" } }),
        row({ id: "clcr0000000000000000000016" }),
      ],
      CONTEXT
    );

    expect(payloads.map(({ id }) => id)).toEqual(["clcr0000000000000000000016"]);
  });

  test("without a backdrop a click outside never closes it", async () => {
    const [popup] = await toPopupPayloads(
      [row({ styling: { ...DEFAULT_POPUP_STYLING, overlay: "none", closeOnClickOutside: true } })],
      CONTEXT
    );

    expect(popup.style.overlay).toBeNull();
    expect(popup.closeOnClickOutside).toBe(false);
  });

  test("a Pop-up only a creative opens still travels: step 9's openers open it from this list", async () => {
    const [popup] = await toPopupPayloads([row({ showOn: "creative" })], CONTEXT);

    expect(popup.showOn).toBe("creative");
  });
});

describe("fitSurveyStylingToSurface", () => {
  test("question texts that would not read on the Pop-up's surface are made readable, light and dark", () => {
    const fitted = fitSurveyStylingToSurface(
      { elementHeadlineColor: { light: "#1e2a5a" }, elementDescriptionColor: { light: "#334155" } },
      { light: "#0f172a", dark: "#0f172a" }
    );

    expect(fitted.cardBackgroundColor).toEqual({ light: "#0f172a", dark: "#0f172a" });
    for (const key of [
      "elementHeadlineColor",
      "elementDescriptionColor",
      "elementUpperLabelColor",
    ] as const) {
      const color = fitted[key];
      expect(getContrastRatio(color?.light ?? "", "#0f172a")).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(color?.dark ?? "", "#0f172a")).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a colour that already reads is kept as the kit set it", () => {
    const fitted = fitSurveyStylingToSurface(
      { elementHeadlineColor: { light: "#1e2a5a" } },
      { light: "#ffffff", dark: "#0b0f17" }
    );

    expect(fitted.elementHeadlineColor?.light).toBe("#1e2a5a");
  });

  test("on a photo the kit's theme stays as it is", () => {
    const kit = { elementHeadlineColor: { light: "#1e2a5a" } };

    expect(fitSurveyStylingToSurface(kit, null)).toBe(kit);
  });

  test("the survey's look follows the content background of the Section it sits in", async () => {
    const [popup] = await toPopupPayloads(
      [
        row({
          content: toStoredPopupContent({
            accessibleName: { "en-US": "Sign up" },
            sections: [
              {
                id: "s",
                background: { type: "color", color: { light: "#ffffff" } },
                contentPosition: "middle",
                contentBackground: { light: "#111827" },
                items: [{ id: "survey", type: "survey", surveyId: SURVEY_ID }],
              },
            ],
          }),
        }),
      ],
      CONTEXT
    );

    expect(popup.survey?.look.styling.cardBackgroundColor).toEqual({ light: "#111827", dark: "#111827" });
  });
});
