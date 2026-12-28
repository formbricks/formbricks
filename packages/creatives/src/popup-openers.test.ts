import { describe, expect, test, vi } from "vitest";
import { EN_ES, popupPayload } from "./__fixtures__/popup";
import { type TResolvePopupOpenersInput, resolvePopupOpeners } from "./popup-resolve";
import { DEFAULT_CREATIVE_STYLE } from "./style";
import type { TPopupOpenerPayload, TPopupPayload } from "./types";

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const ENGLISH_ONLY = { keys: { "en-us": "default", en: "default" }, bases: { en: "default" } };
const SPANISH_PAGE = { now: NOW, language: { explicit: "es-US", browser: [] } };

/** A Banner whose button opens `popup-1`, as `data.popupOpeners` carries it. */
const opener = (overrides: Partial<TPopupOpenerPayload> = {}): TPopupOpenerPayload =>
  ({
    id: "opener-1",
    type: "banner",
    defaultLanguage: "en-US",
    languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
    languageMatch: { keys: {}, bases: {} },
    surveyLanguageMatch: EN_ES,
    autoSelectLanguage: false,
    style: DEFAULT_CREATIVE_STYLE,
    content: {
      message: { "en-US": [{ text: "Plans for 2027 are here." }] },
      button: { label: { "en-US": "Compare plans" } },
      dismissible: true,
      accessibleName: null,
    },
    labels: { siteNotice: { "en-US": "Site notice" }, dismiss: { "en-US": "Dismiss" } },
    position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
    destination: { type: "popup", popupId: "popup-1" },
    showOn: "pageView",
    triggers: [],
    conditions: null,
    displayPercentage: null,
    startAt: null,
    endAt: null,
    ...overrides,
  }) as TPopupOpenerPayload;

const input = (overrides: Partial<TResolvePopupOpenersInput> = {}): TResolvePopupOpenersInput => ({
  openers: [opener()],
  popups: [popupPayload()],
  surveys: [{ id: "survey-1" }],
  page: { now: NOW },
  getShareRoll: () => 0,
  ...overrides,
});

const shownIds = (overrides: Partial<TResolvePopupOpenersInput> = {}): string[] =>
  resolvePopupOpeners(input(overrides)).openers.map(({ id }) => id);

describe("resolvePopupOpeners", () => {
  test("shows an opener with its texts picked and its own Pop-up Destination", () => {
    const [view] = resolvePopupOpeners(input()).openers;

    expect(view).toMatchObject({
      id: "opener-1",
      type: "banner",
      buttonLabel: "Compare plans",
      destination: { type: "popup", popupId: "popup-1" },
    });
  });

  test("ignores the Pop-up's own Show on, Show when, share of visitors and delay", () => {
    const strictPopup = popupPayload({
      showOn: "creative",
      conditions: {
        connector: "and",
        conditions: [],
      } as unknown as TResolvePopupOpenersInput["popups"][0]["conditions"],
      displayPercentage: 1,
      delaySeconds: 30,
    });
    const getShareRoll = vi.fn<TResolvePopupOpenersInput["getShareRoll"]>(() => 99);

    expect(
      shownIds({ popups: [strictPopup], getShareRoll: (id) => (id === "popup-1" ? getShareRoll(id) : 0) })
    ).toEqual(["opener-1"]);
    expect(getShareRoll).not.toHaveBeenCalled();
  });

  test("hides an opener whose Pop-up is not in the list", () => {
    expect(shownIds({ popups: [] })).toEqual([]);
  });

  test("hides an opener whose Pop-up's held survey the SDK can't open", () => {
    expect(shownIds({ surveys: [] })).toEqual([]);
  });

  test("hides an opener whose Pop-up's held survey lacks the language the site set", () => {
    const englishOnly = popupPayload({ surveyLanguageMatch: ENGLISH_ONLY });

    expect(shownIds({ popups: [englishOnly], page: SPANISH_PAGE })).toEqual([]);
    expect(shownIds({ page: SPANISH_PAGE })).toEqual(["opener-1"]);
  });

  test("hides an opener whose Pop-up's Button opens a survey that can't open: not listed, or lacking the language", () => {
    const buttonOnly = (surveyLanguageMatch: TPopupPayload["surveyLanguageMatch"]): TPopupPayload =>
      popupPayload({
        survey: null,
        content: {
          sections: [
            {
              ...popupPayload().content.sections[0],
              items: [{ id: "button", type: "button", label: { "en-US": "Sign up" } }],
            },
          ],
        },
        destination: { type: "survey", surveyId: "survey-2", opensAs: "popup" },
        surveyLanguageMatch,
      });
    const surveys = [{ id: "survey-2" }];

    expect(shownIds({ popups: [buttonOnly(EN_ES)], surveys: [] })).toEqual([]);
    expect(shownIds({ popups: [buttonOnly(ENGLISH_ONLY)], surveys, page: SPANISH_PAGE })).toEqual([]);
    expect(shownIds({ popups: [buttonOnly(EN_ES)], surveys, page: SPANISH_PAGE })).toEqual(["opener-1"]);
  });

  test("shows an opener of a Pop-up without a survey, whatever surveys are listed", () => {
    expect(shownIds({ popups: [popupPayload({ survey: null })], surveys: [] })).toEqual(["opener-1"]);
  });

  test("follows the Pop-up's schedule, naming its next boundary", () => {
    const later = popupPayload({ startAt: "2026-12-20T11:00:00.000Z" });
    const result = resolvePopupOpeners(input({ popups: [later] }));

    expect(result.openers).toEqual([]);
    expect(result.nextChangeAt).toBe(Date.parse("2026-12-20T11:00:00.000Z"));
  });

  test("applies the opener's own rules: its schedule, Show on and share of visitors", () => {
    expect(shownIds({ openers: [opener({ endAt: "2026-12-20T09:00:00.000Z" })] })).toEqual([]);
    expect(shownIds({ openers: [opener({ showOn: "action", triggers: ["signup"] })] })).toEqual([]);
    expect(shownIds({ openers: [opener({ displayPercentage: 50 })], getShareRoll: () => 70 })).toEqual([]);
  });

  test("skips an opener whose Destination kind it doesn't know", () => {
    const unknown = opener({
      destination: { type: "workflow", workflowId: "w" } as unknown as TPopupOpenerPayload["destination"],
    });

    expect(shownIds({ openers: [unknown] })).toEqual([]);
  });
});
