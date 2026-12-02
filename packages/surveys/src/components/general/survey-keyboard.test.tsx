import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, test } from "vitest";
import { ENDING_HEADLINE, buildSurvey, i18n, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * Keyboard contracts of the survey player that hold without a real browser's focus and layout. The
 * ones that need real focus and timing (roving radios with auto-progress across cards, dropdown search,
 * failed-submit focus) stay in `apps/web/playwright/survey-keyboard.spec.ts`.
 */

afterEach(() => {
  cleanup();
});

describe("language switcher", () => {
  const ENGLISH_HEADLINE = "What should we build next?";
  const GERMAN_HEADLINE = "Was sollen wir als Nächstes bauen?";

  const language = (code: string, isDefault: boolean) => ({
    default: isDefault,
    enabled: true,
    language: { id: `language-${code}`, code, alias: null, workspaceId: "workspace-1" },
  });

  const survey = buildSurvey({
    showLanguageSwitch: true,
    languages: [language("en-US", true), language("de-DE", false)],
    elements: [
      {
        id: "q1",
        type: "openText",
        headline: { default: ENGLISH_HEADLINE, "de-DE": GERMAN_HEADLINE },
        required: false,
        inputType: "text",
      },
    ],
  });

  /** Not located by name: the trigger's name changes with the language. It shows the active endonym in a `lang` span. */
  const trigger = (): HTMLElement => {
    const button = document.querySelector<HTMLElement>("button[aria-expanded]:has(span[lang])");
    if (!button) throw new Error("language switcher trigger not rendered");
    return button;
  };
  const germanOption = (): HTMLElement | null => document.querySelector('button[lang="de-DE"]');

  test("Escape closes the popup without picking and hands focus back to the trigger", async () => {
    renderSurvey(survey);
    await screen.findAllByText(ENGLISH_HEADLINE);

    // Named for what it does, with the active language in it (the key, as react-i18next is mocked).
    expect(trigger().getAttribute("aria-label")).toBe("common.language_switch_current");
    trigger().focus();
    fireEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    const option = germanOption();
    expect(option).not.toBeNull();
    option?.focus();

    fireEvent.keyDown(option as HTMLElement, { key: "Escape" });

    await waitFor(() => expect(germanOption()).toBeNull());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger());
    expect(screen.queryAllByText(GERMAN_HEADLINE)).toHaveLength(0);
  });

  test("picking a language also refocuses the trigger", async () => {
    renderSurvey(survey);
    await screen.findAllByText(ENGLISH_HEADLINE);

    fireEvent.click(trigger());
    const option = germanOption() as HTMLElement;
    option.focus();
    fireEvent.click(option);

    await screen.findAllByText(GERMAN_HEADLINE);
    expect(germanOption()).toBeNull();
    expect(trigger().querySelector("span[lang]")?.getAttribute("lang")).toBe("de-DE");
    expect(document.activeElement).toBe(trigger());
  });
});

describe("picture selection", () => {
  test("arrows move focus without selecting; an explicit selection auto-progresses", async () => {
    const survey = buildSurvey({
      isAutoProgressingEnabled: true,
      elements: [
        {
          id: "pictures",
          type: "pictureSelection",
          headline: i18n("Pick the image you prefer"),
          required: true,
          allowMulti: false,
          choices: [
            { id: "first", imageUrl: "https://example.com/first.png" },
            { id: "second", imageUrl: "https://example.com/second.png" },
          ],
        },
      ],
    });
    renderSurvey(survey);
    await screen.findAllByText("Pick the image you prefer");

    // Named by position ("Option 1 of 2"), shown here as its locale key.
    const [first, second] = screen.getAllByRole("radio");
    // One Tab stop for the whole group.
    expect(first.getAttribute("tabindex")).toBe("0");
    expect(second.getAttribute("tabindex")).toBe("-1");

    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });

    // Browsing moves focus and the Tab stop, but selects nothing — so auto-progress, which only fires
    // on a selection, has nothing to fire on while a keyboard user is still looking at the options.
    // That it stays quiet through its delay is a timing property happy-dom cannot prove. The Playwright
    // roving test proves it for single-select and NPS, which share this group's useRovingRadioGroup.
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute("tabindex")).toBe("0");
    expect((first as HTMLInputElement).checked).toBe(false);
    expect((second as HTMLInputElement).checked).toBe(false);

    // Space on a native radio is a click: the explicit selection, which auto-progresses to the ending.
    fireEvent.click(second);
    await screen.findAllByText(ENDING_HEADLINE, undefined, { timeout: 3000 });
  });
});
