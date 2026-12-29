import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { render } from "preact";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import type { TSurveyRendererLook } from "@formbricks/types/formbricks-surveys";
import { renderSurveyInline } from "@/index";
import {
  ENDING_HEADLINE,
  buildSurvey,
  i18n,
  navButton,
  renderSurvey,
  screen,
} from "./__fixtures__/rendered-survey";

/**
 * A survey drawn inside a frame its caller owns (`embedded`, ADR 0107): a Pop-up is the card, so the
 * survey draws none of its card chrome but keeps what its own settings ask for, and wears the look the
 * caller passes. What happy-dom cannot judge (how it looks inside the Pop-up) is checked in the browser
 * with the Pop-up itself.
 *
 * react-i18next is mocked to return keys, so the accessible names here are locale keys.
 */

const CLOSE_LABEL = "common.close_survey";
const PROGRESS_LABEL = "common.survey_progress";
const COUNTDOWN_LABEL = "common.time_remaining_before_the_survey_closes";
const WELCOME_HEADLINE = "Got a minute?";
const HEADLINES = ["What brought you here today?", "Anything else?"];

const language = (code: string, isDefault: boolean) => ({
  default: isDefault,
  enabled: true,
  language: { id: `language-${code}`, code, alias: null, workspaceId: "workspace-1" },
});

/** An Intercept survey with everything a website survey card draws: auto-close, two questions, an ending. */
const interceptSurvey = (overrides: Parameters<typeof buildSurvey>[0] = {}) =>
  buildSurvey({
    type: "app",
    autoClose: 30,
    elements: HEADLINES.map((headline, index) => ({
      id: `q${index.toString()}`,
      type: "openText",
      headline: i18n(headline),
      required: false,
      inputType: "text",
    })),
    ...overrides,
  });

const progressBars = (): HTMLElement[] => screen.queryAllByRole("progressbar", { name: PROGRESS_LABEL });
const cards = (): Element[] => Array.from(document.querySelectorAll('[data-testid^="questionCard-"]'));

const advance = async (headline: string): Promise<void> => {
  fireEvent.click(navButton("common.next"));
  await waitFor(() => expect(screen.getAllByText(headline).length).toBeGreaterThan(0));
};

// The container a test mounted through `renderSurveyInline`, which testing-library's cleanup does not know.
let inlineContainer: HTMLElement | null = null;

afterEach(() => {
  cleanup();
  if (inlineContainer) {
    render(null, inlineContainer);
    inlineContainer.remove();
    inlineContainer = null;
  }
});

describe("embedded survey", () => {
  test("an Intercept survey draws no close button and no auto-close bar, and keeps its progress bar", async () => {
    renderSurvey(interceptSurvey(), { embedded: true });
    await screen.findAllByText(HEADLINES[0]);

    expect(screen.queryAllByRole("button", { name: CLOSE_LABEL })).toHaveLength(0);
    expect(screen.queryAllByRole("progressbar", { name: COUNTDOWN_LABEL })).toHaveLength(0);
    expect(progressBars()).toHaveLength(1);
  });

  test("the same survey inline but not embedded still draws both (control)", async () => {
    renderSurvey(interceptSurvey());
    await screen.findAllByText(HEADLINES[0]);

    expect(screen.getAllByRole("button", { name: CLOSE_LABEL }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("progressbar", { name: COUNTDOWN_LABEL }).length).toBeGreaterThan(0);
  });

  test("draws one card with no surface of its own, whatever arrangement the look asks for", async () => {
    renderSurvey(interceptSurvey(), {
      embedded: true,
      styling: {
        cardArrangement: { linkSurveys: "cardless", appSurveys: "casual" },
        cardBorderColor: { light: "#ff0000" },
      } as never,
    });
    await screen.findAllByText(HEADLINES[0]);

    // No peeking cards behind it, and no card surface: no styling hook, no border, no background.
    expect(cards()).toHaveLength(1);
    const card = cards()[0] as HTMLElement;
    expect(card.getAttribute("data-fb-part")).toBeNull();
    expect(card.style.border).toBe("");
    expect(card.className).not.toContain("bg-survey-bg");

    await advance(HEADLINES[1]);
    expect(cards()).toHaveLength(1);
  });

  test("the progress bar follows the survey's own setting", async () => {
    renderSurvey(interceptSurvey(), { embedded: true, styling: { hideProgressBar: true } as never });
    await screen.findAllByText(HEADLINES[0]);

    expect(progressBars()).toHaveLength(0);
  });

  test("opens on the welcome card, then keeps Back and the language switch as the survey's settings say", async () => {
    renderSurvey(
      interceptSurvey({
        welcomeCard: {
          enabled: true,
          headline: i18n(WELCOME_HEADLINE),
          timeToFinish: false,
          showResponseCount: false,
        },
        showLanguageSwitch: true,
        languages: [language("en-US", true), language("de-DE", false)],
      }),
      { embedded: true, isBrandingEnabled: true }
    );

    await screen.findAllByText(WELCOME_HEADLINE);
    expect(screen.getByRole("link", { name: /common.powered_by/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "common.language_switch_current" })).toBeTruthy();

    await advance(HEADLINES[0]);
    await advance(HEADLINES[1]);
    expect(navButton("common.back")).toBeTruthy();
  });

  test("hides Back when the survey hides it", async () => {
    renderSurvey(interceptSurvey({ isBackButtonHidden: true }), { embedded: true });
    await screen.findAllByText(HEADLINES[0]);

    await advance(HEADLINES[1]);
    expect(screen.queryAllByRole("button", { name: "common.back" })).toHaveLength(0);
  });

  test("reports its display, its first answers and its end, and keeps the ending card on screen", async () => {
    const onDisplayCreated = vi.fn<NonNullable<SurveyContainerProps["onDisplayCreated"]>>();
    const onResponseCreated = vi.fn<NonNullable<SurveyContainerProps["onResponseCreated"]>>();
    const onFinished = vi.fn<NonNullable<SurveyContainerProps["onFinished"]>>();
    const onClose = vi.fn<NonNullable<SurveyContainerProps["onClose"]>>();
    // A preview skips the network but still reports the display, once the survey has somewhere to send it.
    renderSurvey(interceptSurvey(), {
      embedded: true,
      appUrl: "https://app.example.com",
      workspaceId: "workspace12345678901234567",
      onDisplayCreated,
      onResponseCreated,
      onFinished,
      onClose,
    });
    await screen.findAllByText(HEADLINES[0]);
    await waitFor(() => expect(onDisplayCreated).toHaveBeenCalledTimes(1));

    await advance(HEADLINES[1]);
    await waitFor(() => expect(onResponseCreated).toHaveBeenCalledTimes(1));

    fireEvent.click(navButton("common.finish"));
    await screen.findAllByText(ENDING_HEADLINE);
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  test("never closes on a timer: past its auto-close, and on its ending card, it stays drawn", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onClose = vi.fn<NonNullable<SurveyContainerProps["onClose"]>>();
      renderSurvey(interceptSurvey(), { embedded: true, onClose });
      await screen.findAllByText(HEADLINES[0]);

      await vi.advanceTimersByTimeAsync(31_000);
      expect(screen.getAllByText(HEADLINES[0]).length).toBeGreaterThan(0);

      await advance(HEADLINES[1]);
      fireEvent.click(navButton("common.finish"));
      await screen.findAllByText(ENDING_HEADLINE);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(screen.getAllByText(ENDING_HEADLINE).length).toBeGreaterThan(0);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a survey without an ending card reports its end and leaves nothing drawn", async () => {
    const onFinished = vi.fn<NonNullable<SurveyContainerProps["onFinished"]>>();
    renderSurvey(interceptSurvey({ endings: [] }), { embedded: true, onFinished });
    await screen.findAllByText(HEADLINES[0]);

    await advance(HEADLINES[1]);
    fireEvent.click(navButton("common.finish"));

    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(cards()).toHaveLength(0));
  });

  test("an error draws no panel of its own, while a survey that is not embedded keeps it (control)", async () => {
    // Spam protection the host cannot provide: the survey shows its invalid-device error at once.
    const blockedSurvey = interceptSurvey({ recaptcha: { enabled: true, threshold: 0.5 } });

    renderSurvey(blockedSurvey, { embedded: true, isPreviewMode: false });
    const embeddedError = await screen.findByRole("alert");
    expect(embeddedError.className).not.toContain("bg-survey-bg");
    cleanup();

    renderSurvey(blockedSurvey, { isPreviewMode: false });
    expect((await screen.findByRole("alert")).className).toContain("bg-survey-bg");
  });

  test("is ignored by a modal survey, which is its own frame", async () => {
    renderSurvey(interceptSurvey(), { embedded: true, mode: "modal" });
    await screen.findAllByText(HEADLINES[0]);

    expect(screen.getAllByRole("button", { name: CLOSE_LABEL }).length).toBeGreaterThan(0);
  });
});

describe("a look the caller passes", () => {
  const SURVEY_BRAND = "#123456";
  const LOOK_BRAND = "#abcdef";
  const SURVEY_KIT_CSS = { light: "@layer fb-workspace { #fbjs { color: green !important } }" };
  const SURVEY_OWN_CSS = { light: "@layer fb-survey { #fbjs { color: blue !important } }" };
  const LOOK_CSS = { light: "@layer fb-workspace { #fbjs { color: purple !important } }" };
  const LOOK: TSurveyRendererLook = {
    styling: { brandColor: { light: LOOK_BRAND }, cardBorderColor: { light: "#00ff00" } },
    customCss: LOOK_CSS,
  };

  // A survey on its own kit, with Survey-level styling on: neither may show.
  const surveyOnItsOwnKit = () =>
    interceptSurvey({
      styling: {
        overwriteThemeStyling: true,
        brandColor: { light: SURVEY_BRAND },
        cardBorderColor: { light: "#ff0000" },
      },
      resolvedStyling: {
        overwriteThemeStyling: true,
        brandColor: { light: SURVEY_BRAND },
        cardBorderColor: { light: "#ff0000" },
      },
      brandKitCustomCss: SURVEY_KIT_CSS,
    });

  const renderWithLook = (props: Record<string, unknown> = {}) => {
    const container = document.createElement("div");
    container.id = "popup-survey";
    document.body.appendChild(container);
    inlineContainer = container;
    renderSurveyInline({
      survey: surveyOnItsOwnKit(),
      styling: { brandColor: { light: SURVEY_BRAND } },
      customCss: { survey: SURVEY_OWN_CSS },
      isBrandingEnabled: false,
      languageCode: "default",
      containerId: container.id,
      isPreviewMode: true,
      look: LOOK,
      ...props,
    });
  };

  const themeCss = (): string => document.getElementById("formbricks__css__custom")?.textContent ?? "";
  const customCss = (): string => document.getElementById("formbricks__custom-css")?.textContent ?? "";

  test("themes the survey with it, not with the survey's own kit or Survey-level styling", async () => {
    renderWithLook({ embedded: true });
    await screen.findAllByText(HEADLINES[0]);

    expect(themeCss()).toContain(`--fb-brand-color: ${LOOK_BRAND}`);
    expect(themeCss()).not.toContain(SURVEY_BRAND);
  });

  test("applies its CSS alone, neither the survey's kit CSS nor its own", async () => {
    renderWithLook({ embedded: true });
    await screen.findAllByText(HEADLINES[0]);

    expect(customCss()).toContain("purple");
    expect(customCss()).not.toContain("green");
    expect(customCss()).not.toContain("blue");
  });

  test("the card borders of a survey that is not embedded follow it too", async () => {
    renderWithLook({ embedded: false });
    await screen.findAllByText(HEADLINES[0]);

    const current = (cards() as HTMLElement[]).find((card) => card.style.borderColor !== "");
    expect(current?.style.borderColor).toContain("#00ff00");
  });
});
