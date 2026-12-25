import { describe, expect, test, vi } from "vitest";
import { EN_ES, popupPayload } from "./__fixtures__/popup";
import { type TResolvePopupsInput, getPopupView, resolvePopups } from "./popup-resolve";
import type { TPopupItemPayload, TPopupPayload } from "./types";

const NOW = Date.parse("2026-12-20T10:00:00.000Z");

const input = (overrides: Partial<TResolvePopupsInput> = {}): TResolvePopupsInput => ({
  popups: [popupPayload()],
  surveys: [{ id: "survey-1" }],
  page: { now: NOW },
  getShareRoll: () => 0,
  ...overrides,
});

const shownIds = (overrides: Partial<TResolvePopupsInput> = {}): string[] =>
  resolvePopups(input(overrides)).popups.map(({ id }) => id);

/** The Medicare Pop-up with one more item in its header. */
const withHeaderItem = (item: TPopupItemPayload): TPopupPayload => {
  const payload = popupPayload();
  payload.content.sections[0].items.push(item);
  return payload;
};

const BUTTON: TPopupItemPayload = { id: "button", type: "button", label: { "en-US": "Sign up" } };

describe("getPopupView", () => {
  test("picks every text in the default language, keeping the look and the survey as delivered", () => {
    const view = getPopupView(popupPayload());

    expect(view).toEqual({
      id: "popup-1",
      type: "popup",
      language: "en-US",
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
              alt: "CareCompass",
            },
            { id: "headline", type: "headline", text: "Open Enrollment is Oct. 15 – Dec. 7" },
            {
              id: "text",
              type: "text",
              runs: [{ text: "Get updates, " }, { text: "straight to your inbox", bold: true }],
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
      accessibleName: "Sign up for reminders",
      closeLabel: "Close",
      style: popupPayload().style,
      closeOnClickOutside: true,
      survey: popupPayload().survey,
      destination: null,
    });
  });

  test("picks the visitor's language text by text, falling back for a missing or empty translation", () => {
    const view = getPopupView(popupPayload(), { explicit: "es", browser: [] });
    const [logo, headline, text] = view?.sections[0].items ?? [];

    expect(logo).toMatchObject({ alt: "CareCompass (es)" });
    expect(headline).toMatchObject({ text: "La inscripción abierta" });
    // Only blanks in Spanish: the default language's runs show.
    expect(text).toMatchObject({
      runs: [{ text: "Get updates, " }, { text: "straight to your inbox", bold: true }],
    });
    // No Spanish accessible name: the default one.
    expect(view?.accessibleName).toBe("Sign up for reminders");
    expect(view?.closeLabel).toBe("Cerrar");
  });

  test("uses the browser's languages only when the Pop-up uses browser language", () => {
    const visitor = { browser: ["es-MX"] };

    expect(getPopupView(popupPayload(), visitor)?.closeLabel).toBe("Close");
    expect(getPopupView(popupPayload({ autoSelectLanguage: true }), visitor)?.closeLabel).toBe("Cerrar");
  });

  test("leaves a decorative image's text alternative empty, and the name empty without one", () => {
    const payload = popupPayload({ accessibleName: null });
    const logo = payload.content.sections[0].items[0];
    if (logo.type === "image") logo.alt = null;
    const view = getPopupView(payload);

    expect(view?.sections[0].items[0]).toMatchObject({ alt: "" });
    expect(view?.accessibleName).toBeNull();
  });

  test("keeps a Button's Destination, opening a link survey in the language the site set", () => {
    const view = getPopupView(
      popupPayload({
        survey: null,
        content: { sections: [{ ...popupPayload().content.sections[0], items: [BUTTON] }] },
        destination: { type: "survey", surveyId: "s2", opensAs: "newTab", url: "https://app.test/s/s2" },
      }),
      { explicit: "es-US", browser: [] }
    );

    expect(view?.sections[0].items).toEqual([{ id: "button", type: "button", label: "Sign up" }]);
    expect(view?.destination).toEqual({
      type: "survey",
      surveyId: "s2",
      opensAs: "newTab",
      url: "https://app.test/s/s2?lang=es-US",
    });
  });

  test("draws nothing for a Button with nothing to open", () => {
    expect(getPopupView(withHeaderItem(BUTTON))).toBeNull();
  });

  // ADR 0108: the whole Pop-up is skipped, never drawn in part, when a newer editor added something.
  describe("skips the whole Pop-up when it holds something this script doesn't know", () => {
    test("a content item of an unknown type", () => {
      const payload = withHeaderItem({ id: "video", type: "video" } as unknown as TPopupItemPayload);

      expect(getPopupView(payload)).toBeNull();
    });

    test("a Section background of an unknown type", () => {
      const payload = popupPayload();
      payload.content.sections[1].background = {
        type: "gradient",
      } as unknown as TPopupPayload["content"]["sections"][number]["background"];

      expect(getPopupView(payload)).toBeNull();
    });

    test("a Button Destination of an unknown kind", () => {
      const payload = withHeaderItem(BUTTON);
      payload.survey = null;
      payload.destination = { type: "chat" } as unknown as TPopupPayload["destination"];

      expect(getPopupView(payload)).toBeNull();
    });

    test("a survey Destination that opens in a way it doesn't know", () => {
      const payload = withHeaderItem(BUTTON);
      payload.survey = null;
      payload.destination = {
        type: "survey",
        surveyId: "survey-1",
        opensAs: "sidePanel",
      } as unknown as TPopupPayload["destination"];

      expect(getPopupView(payload)).toBeNull();
    });
  });
});

describe("resolvePopups", () => {
  test("offers a Pop-up on every page view, with its texts picked", () => {
    const { popups } = resolvePopups(
      input({ page: { now: NOW, language: { explicit: "es", browser: [] } } })
    );

    expect(popups).toEqual([expect.objectContaining({ id: "popup-1", closeLabel: "Cerrar" })]);
  });

  test("never offers one only a creative opens", () => {
    expect(shownIds({ popups: [popupPayload({ showOn: "creative" })] })).toEqual([]);
  });

  test("offers one shown on an action only once one of its actions fired", () => {
    const onAction = popupPayload({ showOn: "action", triggers: ["Checkout"] });

    expect(shownIds({ popups: [onAction] })).toEqual([]);
    expect(shownIds({ popups: [onAction], page: { now: NOW, firedActions: new Set(["Checkout"]) } })).toEqual(
      ["popup-1"]
    );
  });

  test("follows its schedule and names the next start or end time still ahead", () => {
    const later = popupPayload({ id: "later", startAt: "2026-12-21T00:00:00.000Z" });
    const ending = popupPayload({ id: "ending", endAt: "2026-12-20T12:00:00.000Z" });
    const result = resolvePopups(input({ popups: [later, ending] }));

    expect(result.popups.map(({ id }) => id)).toEqual(["ending"]);
    expect(result.nextChangeAt).toBe(Date.parse("2026-12-20T12:00:00.000Z"));
  });

  test("leaves out a Pop-up whose held survey the SDK can't open", () => {
    expect(shownIds({ surveys: [] })).toEqual([]);
  });

  test("leaves out a Pop-up whose held survey lacks the language the site set", () => {
    const englishOnlySurvey = popupPayload({
      surveyLanguageMatch: { keys: { "en-us": "default", en: "default" }, bases: { en: "default" } },
    });
    const page = { now: NOW, language: { explicit: "es-US", browser: [] } };

    expect(shownIds({ popups: [englishOnlySurvey], page })).toEqual([]);
    expect(shownIds({ popups: [popupPayload({ surveyLanguageMatch: EN_ES })], page })).toEqual(["popup-1"]);
  });

  test("leaves out a Pop-up whose Button opens a website survey the SDK can't open", () => {
    const payload = popupPayload({
      survey: null,
      content: { sections: [{ ...popupPayload().content.sections[0], items: [BUTTON] }] },
      destination: { type: "survey", surveyId: "survey-2", opensAs: "popup" },
    });

    expect(shownIds({ popups: [payload] })).toEqual([]);
    expect(shownIds({ popups: [payload], surveys: [{ id: "survey-2" }] })).toEqual(["popup-1"]);
  });

  test("rolls the share of visitors last, only for a Pop-up that would otherwise show", () => {
    const getShareRoll = vi.fn<TResolvePopupsInput["getShareRoll"]>(() => 60);
    const shared = popupPayload({ displayPercentage: 50 });

    expect(shownIds({ popups: [shared], getShareRoll })).toEqual([]);
    expect(shownIds({ popups: [shared], surveys: [], getShareRoll })).toEqual([]);
    expect(getShareRoll).toHaveBeenCalledTimes(1);
  });

  test("skips a Pop-up it can't draw and keeps the others, newest first", () => {
    const unknown = withHeaderItem({ id: "video", type: "video" } as unknown as TPopupItemPayload);
    unknown.id = "unknown";

    expect(shownIds({ popups: [unknown, popupPayload({ id: "older" })] })).toEqual(["older"]);
  });

  test("says why it left each one out, for the debug panel", () => {
    const unknown = withHeaderItem({ id: "video", type: "video" } as unknown as TPopupItemPayload);
    unknown.id = "unknown";
    const onSkip = vi.fn<NonNullable<TResolvePopupsInput["onSkip"]>>();
    resolvePopups(
      input({
        popups: [
          popupPayload({ id: "opener-only", showOn: "creative" }),
          popupPayload({ id: "later", startAt: "2026-12-21T00:00:00.000Z" }),
          popupPayload({
            id: "no-survey",
            survey: { surveyId: "gone", look: { styling: {}, customCss: null } },
          }),
          popupPayload({ id: "on-action", showOn: "action", triggers: ["Checkout"] }),
          unknown,
          popupPayload({ id: "unlucky", displayPercentage: 50 }),
          popupPayload({ id: "shown" }),
        ],
        getShareRoll: () => 60,
        onSkip,
      })
    );

    expect(onSkip.mock.calls).toEqual([
      ["opener-only", "creative"],
      ["later", "schedule"],
      ["no-survey", "survey"],
      ["on-action", "page"],
      ["unknown", "unknown"],
      ["unlucky", "share"],
    ]);
  });
});
