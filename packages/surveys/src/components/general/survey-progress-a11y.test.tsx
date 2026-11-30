import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, test } from "vitest";
import {
  ENDING_HEADLINE,
  buildSurvey,
  i18n,
  navButton,
  renderSurvey,
  screen,
} from "./__fixtures__/rendered-survey";

/**
 * Progress semantics of the rendered survey (ENG-1070). The bar is `role="progressbar"` with a name
 * and a determinate 0..100 value, and the value can never drift from the painted width. The forward
 * walk across a real stacked layout stays in `apps/web/playwright/survey-progress-a11y.spec.ts`; the
 * variants below only need the rendered tree.
 *
 * react-i18next is mocked to return keys, so the accessible names here are locale keys.
 */
const PROGRESS_LABEL = "common.survey_progress";
const COUNTDOWN_LABEL = "common.time_remaining_before_the_survey_closes";
const COUNTDOWN_ANNOUNCEMENT = "common.survey_closes_automatically_in_x_seconds";

const HEADLINES = ["What brought you here today?", "How did you hear about us?", "Anything else?"];

const progressSurvey = (overrides: Parameters<typeof buildSurvey>[0] = {}) =>
  buildSurvey({
    welcomeCard: {
      enabled: true,
      headline: i18n("Welcome"),
      timeToFinish: false,
      showResponseCount: false,
    },
    // Optional, so navigation is pure: progress depends on the card position, never on an answer.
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

/**
 * The one value every rendered bar agrees on, after checking each is determinate and painted at
 * exactly that value. Normally one bar is rendered; two disagreeing would itself be a defect.
 */
const reportedProgress = (): number => {
  const bars = progressBars();
  expect(bars.length, "a named progress bar should be rendered").toBeGreaterThan(0);
  const values = bars.map((bar) => {
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    // Present, not just numeric: Number(null) is 0, so a bar with no value would pass on the welcome card.
    const valueNow = bar.getAttribute("aria-valuenow");
    expect(valueNow, "a determinate bar must declare aria-valuenow").not.toBeNull();
    const value = Number(valueNow);
    expect((bar.firstElementChild as HTMLElement).style.width, "painted width must equal aria-valuenow").toBe(
      `${value.toString()}%`
    );
    return value;
  });
  expect(new Set(values).size, "all rendered bars must report the same progress").toBe(1);
  return values[0];
};

const advance = async (headline: string): Promise<void> => {
  fireEvent.click(navButton("common.next"));
  await waitFor(() => expect(screen.getAllByText(headline).length).toBeGreaterThan(0));
};

afterEach(() => {
  cleanup();
});

describe("survey progress bar", () => {
  test("back navigation moves the reported progress back down", async () => {
    renderSurvey(progressSurvey());
    await waitFor(() => expect(reportedProgress()).toBe(0));

    await advance(HEADLINES[0]);
    await waitFor(() => expect(reportedProgress()).toBeGreaterThan(0));
    const firstValue = reportedProgress();

    await advance(HEADLINES[1]);
    await waitFor(() => expect(reportedProgress()).toBeGreaterThan(firstValue));

    fireEvent.click(navButton("common.back"));
    await waitFor(() => expect(reportedProgress()).toBe(firstValue));
  });

  test("the cardless layout exposes the same semantics, and none on its welcome card", async () => {
    // The resolved styling the host passes (the survey's own when it overwrites the theme).
    renderSurvey(progressSurvey(), {
      styling: { cardArrangement: { linkSurveys: "cardless", appSurveys: "straight" } } as never,
    });
    await screen.findAllByText("Welcome");

    // The cardless layout deliberately hides the bar on the welcome card, so it must be absent from
    // the accessibility tree there rather than present and reporting 0.
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);

    await advance(HEADLINES[0]);
    await waitFor(() => expect(progressBars()).toHaveLength(1));
    const firstValue = reportedProgress();
    expect(firstValue).toBeGreaterThan(0);

    await advance(HEADLINES[1]);
    await advance(HEADLINES[2]);
    fireEvent.click(navButton("common.finish"));
    await screen.findAllByText(ENDING_HEADLINE);
    await waitFor(() => expect(reportedProgress()).toBe(100));
    expect(progressBars()).toHaveLength(1);
  });

  test("hiding the progress bar leaves nothing behind in the accessibility tree", async () => {
    renderSurvey(progressSurvey(), { styling: { hideProgressBar: true } as never });
    await screen.findAllByText("Welcome");
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);

    // Still true after navigating: the role is not attached late by a different path.
    await advance(HEADLINES[0]);
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
  });
});

/**
 * The auto-close countdown renders only for app surveys with `autoClose` set, on the first card
 * before any interaction.
 */
describe("app survey auto-close countdown", () => {
  const countdownSurvey = () =>
    progressSurvey({
      type: "app",
      autoClose: 30,
      // No welcome card, so the countdown shows on the first question card.
      welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
    });

  const announcementRegion = (): HTMLElement | null =>
    screen
      .queryByRole("progressbar", { name: COUNTDOWN_LABEL })
      ?.parentElement?.querySelector<HTMLElement>('.sr-only[aria-live="polite"][aria-atomic="true"]') ?? null;

  test("is an indeterminate progressbar with a polite one-shot announcement", async () => {
    // Record every state the announcement region passes through, from the moment it mounts.
    const states: string[] = [];
    const observed = new WeakSet<Element>();
    const observer = new MutationObserver(() => {
      const region = announcementRegion();
      if (!region) return;
      if (!observed.has(region)) {
        observed.add(region);
        states.push(region.textContent ?? "");
      }
      if (states.at(-1) !== region.textContent) states.push(region.textContent ?? "");
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    renderSurvey(countdownSurvey());

    // Two progress bars share the card; a screen reader user can only tell them apart by name.
    const countdown = await screen.findByRole("progressbar", { name: COUNTDOWN_LABEL });
    expect(progressBars()).toHaveLength(1);

    // Indeterminate by design: the bar is CSS-animated, so ARIA says to omit aria-valuenow rather than
    // declare a value nobody updates. This is exactly the attribute a well-meaning refactor would add.
    expect(countdown.hasAttribute("aria-valuenow")).toBe(false);

    // The shrinking bar is visual only; the deadline is stated once, politely, into a region that
    // mounted empty so assistive tech observes a content change.
    await waitFor(() => expect(announcementRegion()?.textContent).toBe(COUNTDOWN_ANNOUNCEMENT));
    expect(screen.getAllByText(COUNTDOWN_ANNOUNCEMENT)).toHaveLength(1);
    observer.disconnect();
    expect(states[0], "the live region should mount empty").toBe("");
    expect(states.at(-1)).toBe(COUNTDOWN_ANNOUNCEMENT);
  });

  test("leaves the accessibility tree, announcement included, once the respondent interacts", async () => {
    renderSurvey(countdownSurvey());
    await screen.findByRole("progressbar", { name: COUNTDOWN_LABEL });

    // Answering cancels the countdown, so "closes in 30 seconds" must not be left behind as if true.
    fireEvent.pointerDown(screen.getAllByRole("textbox")[0]);

    await waitFor(() =>
      expect(screen.queryAllByRole("progressbar", { name: COUNTDOWN_LABEL })).toHaveLength(0)
    );
    expect(screen.queryAllByText(COUNTDOWN_ANNOUNCEMENT)).toHaveLength(0);
    expect(progressBars(), "the survey progress bar is unaffected by the countdown").toHaveLength(1);
  });
});
