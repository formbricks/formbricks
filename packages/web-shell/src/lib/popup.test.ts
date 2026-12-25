import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type TPopupView, loadPopupImages, renderPopup } from "@formbricks/creatives";
import type { TSurveyProps } from "@formbricks/sdk-core/web";
import { createPopupDisplay } from "@/lib/popup";
import { createFakeRenderer, lastRender, resetPage, settle } from "@/tests/page";

/*
 * The shell's side of a Pop-up (spec 7, ADR 0107): what it builds on the page, how it mounts the survey
 * the Pop-up holds, and what it answers SDK Core. When a Pop-up opens is SDK Core's, tested there.
 */

const LOOK = { styling: { brandColor: { light: "#0f766e" } }, customCss: null };

const view = (overrides: Partial<TPopupView> = {}): TPopupView => ({
  id: "popup-1",
  type: "popup",
  sections: [
    {
      id: "s",
      background: { type: "none" },
      contentPosition: "middle",
      contentBackground: null,
      items: [
        { id: "h", type: "headline", text: "Stay in touch" },
        { id: "survey", type: "survey" },
      ],
    },
  ],
  accessibleName: null,
  closeLabel: "Close",
  style: {
    width: 480,
    overlay: "rgba(49, 65, 88, 0.8)",
    frame: {
      light: { backgroundColor: "#ffffff", textColor: "#0f172a", borderColor: null },
      dark: { backgroundColor: "#0b0f17", textColor: "#f8fafc", borderColor: null },
      borderRadius: 8,
      padding: { desktop: 24, phone: 16 },
    },
    headline: { light: "#0f172a", dark: "#f8fafc", fontSize: 24, fontWeight: 700 },
    text: { light: "#334155", dark: "#cbd5e1", fontSize: 14, fontWeight: 400 },
    button: {
      light: { backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null },
      dark: { backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null },
      desktop: { fontSize: 16, paddingX: 12, paddingY: 12 },
      phone: { fontSize: 16, paddingX: 12, paddingY: 12 },
      borderRadius: 8,
      fontWeight: 500,
    },
    pageFont: false,
    customCss: null,
  },
  closeOnClickOutside: true,
  survey: { surveyId: "survey-1", look: LOOK },
  destination: null,
  ...overrides,
});

const SURVEY = {
  id: "survey-3",
  props: {
    appUrl: "https://app.formbricks.test",
    survey: { id: "survey-1" },
    languageCode: "default",
    appearance: "light",
  } as unknown as TSurveyProps,
};

const APP_URL = "https://app.formbricks.test";
const getAppUrl = () => APP_URL;

beforeEach(() => {
  resetPage();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // `/js/sdk/web-popup.js` already loaded; its own loading is tested below.
  window.formbricksPopupDrawing = { renderPopup, loadPopupImages };
});

afterEach(() => {
  vi.restoreAllMocks();
  delete window.formbricksSurveys;
  delete window.formbricksPopupDrawing;
});

const hostOf = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-formbricks-creative]");

describe("a Pop-up holding a survey", () => {
  test("mounts the survey in the page, in the host's survey slot, embedded and in the Pop-up's look", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const answer = vi.fn<(message: unknown) => void>();

    await createPopupDisplay(answer, getAppUrl).show(view(), SURVEY);

    const container = hostOf()?.querySelector<HTMLElement>(":scope > [slot='survey']");
    expect(container?.id).toBe("formbricks-popup-survey");
    expect(hostOf()?.shadowRoot?.querySelector("slot[name='survey']")).not.toBeNull();
    expect(lastRender(renderer)).toMatchObject({
      survey: { id: "survey-1" },
      mode: "inline",
      containerId: "formbricks-popup-survey",
      embedded: true,
      look: LOOK,
      autoFocus: false,
    });
    expect(answer).toHaveBeenCalledWith({ type: "popup.shown", id: "popup-1" });
  });

  test("answers what the survey reports under its show's id", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const answer = vi.fn<(message: unknown) => void>();
    await createPopupDisplay(answer, getAppUrl).show(view(), SURVEY);

    const render = lastRender(renderer);
    render.onDisplayCreated();
    render.onResponseCreated("response-1");
    render.onFinished("response-1");

    expect(answer.mock.calls.map(([message]) => message)).toEqual([
      { type: "popup.shown", id: "popup-1" },
      { type: "survey.displayCreated", id: "survey-3" },
      { type: "survey.responseCreated", id: "survey-3", responseId: "response-1" },
      { type: "survey.finished", id: "survey-3", responseId: "response-1" },
    ]);
  });

  test("reports the survey's language switch, and redraws its own texts in the language SDK Core sends", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const answer = vi.fn<(message: unknown) => void>();
    const display = createPopupDisplay(answer, getAppUrl);
    await display.show(view(), SURVEY);

    (lastRender(renderer) as unknown as { onLanguageChange: (code: string) => void }).onLanguageChange(
      "de-DE"
    );
    expect(answer).toHaveBeenLastCalledWith({ type: "popup.language", id: "popup-1", language: "de-DE" });

    const german = view({ language: "de-DE", closeLabel: "Schließen" });
    german.sections[0].items[0] = { id: "h", type: "headline", text: "Bleiben Sie dran" };
    display.translate(german);
    // Another Pop-up's texts never land in this one.
    display.translate({ ...german, id: "popup-2", closeLabel: "Fermer" });

    const shadow = document.querySelector("[data-formbricks-creative]")?.shadowRoot;
    expect(shadow?.querySelector(".fb-creative-popup")?.getAttribute("lang")).toBe("de-DE");
    expect(shadow?.querySelector("h2")?.textContent).toBe("Bleiben Sie dran");
    expect(shadow?.querySelector(".fb-creative-popup-dismiss")?.getAttribute("aria-label")).toBe("Schließen");
    expect(document.getElementById("formbricks-popup-survey")?.isConnected).toBe(true);
  });

  test("the X unmounts its survey, takes the Pop-up and the survey's CSS off, and answers popup.closed", async () => {
    // Unmounted while still on the page, so the survey's effects clean up its listeners.
    const unmountSurvey = vi.fn<(container: HTMLElement) => boolean>((container) => container.isConnected);
    const renderer = { ...createFakeRenderer(), unmountSurvey };
    window.formbricksSurveys = renderer;
    const answer = vi.fn<(message: unknown) => void>();
    await createPopupDisplay(answer, getAppUrl).show(view(), SURVEY);
    const container = document.getElementById("formbricks-popup-survey");

    hostOf()?.shadowRoot?.querySelector<HTMLButtonElement>(".fb-creative-popup-dismiss")?.click();

    expect(hostOf()).toBeNull();
    expect(container).not.toBeNull();
    expect(unmountSurvey).toHaveBeenCalledWith(container);
    expect(unmountSurvey).toHaveReturnedWith(true);
    expect(renderer.removeCustomCss).toHaveBeenCalled();
    expect(answer).toHaveBeenLastCalledWith({ type: "popup.closed", id: "popup-1" });
  });

  test("a renderer that fails to load leaves nothing on the page and answers popup.closed unshown", async () => {
    vi.useFakeTimers();
    const answer = vi.fn<(message: unknown) => void>();
    const shown = createPopupDisplay(answer, getAppUrl).show(view(), SURVEY);
    document.head.querySelector("script")?.dispatchEvent(new Event("error"));
    await vi.runAllTimersAsync();
    await shown;
    vi.useRealTimers();

    expect(hostOf()).toBeNull();
    expect(answer.mock.calls.map(([message]) => message)).toEqual([{ type: "popup.closed", id: "popup-1" }]);
  });

  test("one with an item the drawing file doesn't know is skipped whole, answering popup.closed unshown", async () => {
    // A drawing file older than this shell (ADR 0110): never a Pop-up with a piece missing.
    const answer = vi.fn<(message: unknown) => void>();
    const newer = view({
      survey: null,
      sections: [{ ...view().sections[0], items: [{ id: "v", type: "video" } as never] }],
    });

    await createPopupDisplay(answer, getAppUrl).show(newer, null);

    expect(hostOf()).toBeNull();
    expect(answer.mock.calls.map(([message]) => message)).toEqual([{ type: "popup.closed", id: "popup-1" }]);
  });

  test("an appearance set while the renderer loads is the one the survey opens in", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const display = createPopupDisplay(vi.fn<Parameters<typeof createPopupDisplay>[0]>(), getAppUrl);

    const shown = display.show(view(), SURVEY);
    display.update("survey-3", "dark");
    await shown;

    expect(lastRender(renderer)).toMatchObject({ appearance: "dark" });
  });

  test("SDK Core's close takes it off without an answer, also while it loads", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const answer = vi.fn<(message: unknown) => void>();
    const display = createPopupDisplay(answer, getAppUrl);

    const shown = display.show(view(), SURVEY);
    display.close();
    await shown;
    await settle();

    expect(hostOf()).toBeNull();
    expect(renderer.renderSurvey).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });
});

describe("a Pop-up with a Button", () => {
  test("answers popup.click when it is pressed", async () => {
    const answer = vi.fn<(message: unknown) => void>();
    const buttonView = view({
      survey: null,
      destination: { type: "link", url: "https://example.com" },
      sections: [
        {
          id: "s",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items: [{ id: "b", type: "button", label: "Join" }],
        },
      ],
    });
    await createPopupDisplay(answer, getAppUrl).show(buttonView, null);

    hostOf()?.shadowRoot?.querySelector<HTMLButtonElement>(".fb-creative-popup-button")?.click();

    expect(answer).toHaveBeenLastCalledWith({ type: "popup.click", id: "popup-1" });
    expect(hostOf()?.querySelector("[slot='survey']")).toBeNull();
  });
});

describe("the Pop-up's drawing code (ADR 0110)", () => {
  const BUTTON_VIEW = view({ survey: null, sections: [{ ...view().sections[0], items: [] }] });
  const popupScript = (): HTMLScriptElement | null =>
    document.head.querySelector<HTMLScriptElement>("script[src*='/js/sdk/web-popup.js']");

  test("loads from the app URL with the page's nonce when a Pop-up is prepared, then draws from it", async () => {
    delete window.formbricksPopupDrawing;
    window.__formbricksNonce = "nonce-1";
    const display = createPopupDisplay(vi.fn<Parameters<typeof createPopupDisplay>[0]>(), getAppUrl);

    display.prepare(BUTTON_VIEW);
    const script = popupScript();
    expect(script?.src).toBe(`${APP_URL}/js/sdk/web-popup.js?v=dev`);
    expect(script?.nonce).toBe("nonce-1");

    const answer = vi.fn<(message: unknown) => void>();
    const shown = createPopupDisplay(answer, getAppUrl).show(BUTTON_VIEW, null);
    window.formbricksPopupDrawing = { renderPopup, loadPopupImages };
    script?.dispatchEvent(new Event("load"));
    await shown;

    expect(document.head.querySelectorAll("script[src*='/js/sdk/web-popup.js']")).toHaveLength(1);
    expect(hostOf()).not.toBeNull();
    expect(answer).toHaveBeenCalledWith({ type: "popup.shown", id: "popup-1" });
  });

  test("a load that fails skips the Pop-up, answering popup.closed unshown, and the next one retries", async () => {
    delete window.formbricksPopupDrawing;
    const answer = vi.fn<(message: unknown) => void>();
    const display = createPopupDisplay(answer, getAppUrl);

    const shown = display.show(BUTTON_VIEW, null);
    popupScript()?.dispatchEvent(new Event("error"));
    await shown;

    expect(hostOf()).toBeNull();
    expect(answer.mock.calls.map(([message]) => message)).toEqual([{ type: "popup.closed", id: "popup-1" }]);
    expect(popupScript()).toBeNull();

    void display.show(BUTTON_VIEW, null);
    expect(popupScript()?.src).toMatch(/\/js\/sdk\/web-popup\.js\?v=dev&retry=\d+$/);
    popupScript()?.dispatchEvent(new Event("error"));
  });

  test("a load that takes longer than 10 s skips the Pop-up the same way", async () => {
    vi.useFakeTimers();
    delete window.formbricksPopupDrawing;
    const answer = vi.fn<(message: unknown) => void>();

    const shown = createPopupDisplay(answer, getAppUrl).show(BUTTON_VIEW, null);
    await vi.advanceTimersByTimeAsync(10_000);
    await shown;
    vi.useRealTimers();

    expect(hostOf()).toBeNull();
    expect(answer.mock.calls.map(([message]) => message)).toEqual([{ type: "popup.closed", id: "popup-1" }]);
    expect(popupScript()).toBeNull();
  });
});
