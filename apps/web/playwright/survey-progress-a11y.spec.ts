import { createId } from "@paralleldrive/cuid2";
import { type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { type TSurveyEnding } from "@formbricks/types/surveys/types";
import { transformQuestionsToBlocks } from "@/app/lib/api/survey-transformation";
import { test } from "./lib/fixtures";

/**
 * Progress semantics of the rendered link survey (ENG-1070).
 *
 * The survey progress bar used to be a plain `<div>`: visible on screen, absent
 * from the accessibility tree. It now declares `role="progressbar"` with an
 * accessible name and a determinate 0..100 value.
 *
 * The guarantee worth a test is not that the attributes exist, but that
 * `aria-valuenow` can never drift from what is painted: one clamped, floored
 * expression drives both the indicator's inline width and the exposed value. A
 * refactor that splits them (floor one, round the other) is exactly the silent
 * regression this spec catches — a screen reader announcing 17% over a 16% bar
 * looks fine in every screenshot.
 *
 * Covered here: determinate semantics + name on the default (stacked) link-survey
 * layout, and value == painted width on every card of a full walk, 0 on the welcome
 * card to 100 on the ending card, strictly increasing between. Five question cards
 * make four of the six values truncate, which is where a split computation drifts.
 *
 * Back navigation, the cardless layout, `hideProgressBar` and the auto-close
 * countdown are attribute contracts covered by
 * packages/surveys/src/components/general/survey-progress-a11y.test.tsx.
 *
 * Tagged @slow — it walks a six-card survey end to end.
 * The tag is metadata only; the spec still runs in the standard `pnpm test:e2e`
 * job (testMatch **\/*.spec.ts).
 */

type I18n = { default: string };
const i18nValue = (value: string): I18n => ({ default: value });

/** en-US value of `common.survey_progress` (packages/surveys/locales/en-US.json). */
const PROGRESS_LABEL = "Survey progress";
const ENDING_HEADLINE = "Thanks for walking the bar!";

/**
 * Five question blocks plus one ending = six cards, so the reported percentages are
 * 16/33/50/66/83/100. Four of the six truncate, which is precisely where a width
 * computed one way and an aria value computed another would start to disagree.
 */
const QUESTION_HEADLINES = [
  "What brought you here today?",
  "How did you hear about us?",
  "What are you trying to achieve?",
  "What nearly stopped you?",
  "Anything else on your mind?",
];

/** Number of advance clicks from the welcome card to the ending card. */
const WALK_STEPS = QUESTION_HEADLINES.length + 1;

const CARD_TIMEOUT = 15_000;
const ACTION_TIMEOUT = 8_000;

const buildQuestions = () =>
  QUESTION_HEADLINES.map((headline) => ({
    id: createId(),
    type: "openText",
    headline: i18nValue(headline),
    // Optional so the walk is a pure navigation flow: the progress value must
    // depend on the card position, never on whether an answer was given.
    required: false,
    inputType: "text",
    charLimit: { enabled: false },
  }));

type TLegacyQuestions = Parameters<typeof transformQuestionsToBlocks>[0];

/**
 * Seeds a published multi-card survey straight through Prisma — the same boundary
 * the `users` fixture writes through, so no login or dashboard step is needed for
 * the link-survey cases. The legacy `questions` shape is converted with the SAME
 * `transformQuestionsToBlocks` the v1 management API uses server-side, so the stored
 * blocks cannot drift from the API contract. Created as `inProgress` because
 * `/s/<id>` 404s for drafts.
 */
const seedProgressSurvey = async (workspaceId: string, createdBy: string): Promise<string> => {
  const endings = [
    {
      id: createId(),
      type: "endScreen" as const,
      headline: i18nValue(ENDING_HEADLINE),
      subheader: i18nValue("We appreciate your feedback."),
    },
  ] as unknown as TSurveyEnding[];
  const blocks = transformQuestionsToBlocks(buildQuestions() as unknown as TLegacyQuestions, endings);

  const survey = await prisma.survey.create({
    data: {
      workspaceId,
      createdBy,
      name: "Progress semantics (stacked)",
      type: "link",
      status: "inProgress",
      welcomeCard: {
        enabled: true,
        headline: i18nValue("Welcome"),
        timeToFinish: false,
        showResponseCount: false,
      } as unknown as Prisma.InputJsonValue,
      blocks: blocks as unknown as Prisma.InputJsonValue[],
      endings: endings as unknown as Prisma.InputJsonValue[],
    },
    select: { id: true },
  });
  return survey.id;
};

/**
 * Off-screen stacked cards render a dummy copy of the nav buttons with
 * `tabindex="-1"`; only the current card's buttons are focusable. Same locator
 * shape as survey-keyboard.spec.ts.
 */
const navButton = (page: Page, name: string | RegExp): Locator =>
  page.getByRole("button", { name }).and(page.locator('[tabindex="0"]'));

const advanceButton = (page: Page): Locator => navButton(page, /^(Next|Finish)$/);

interface BarSnapshot {
  valueNow: number | null;
  valueMin: string | null;
  valueMax: string | null;
  indicatorWidth: string | null;
}

/**
 * Reads every rendered progress bar in ONE evaluate, so the exposed value and the
 * painted width are always sampled from the same render. Reading them with two
 * round-trips could straddle a re-render and either hide a real mismatch or invent
 * one.
 *
 * Normally exactly one bar is rendered: the "straight" arrangement keeps four
 * stacked cards mounted, but only the current one gets real content (the peeking
 * cards render a dummy body, see wrappers/stacked-card.tsx). The helper still reads
 * all of them and requires agreement, because the swap between outgoing and incoming
 * card is staggered by 300ms and could briefly mount two — and two bars disagreeing
 * would itself be a defect worth failing on.
 */
const readBars = (page: Page): Promise<BarSnapshot[]> =>
  page.locator('[role="progressbar"]').evaluateAll((elements) =>
    elements.map((element) => {
      const valueNow = element.getAttribute("aria-valuenow");
      const indicator = element.firstElementChild as HTMLElement | null;
      return {
        valueNow: valueNow === null ? null : Number(valueNow),
        valueMin: element.getAttribute("aria-valuemin"),
        valueMax: element.getAttribute("aria-valuemax"),
        indicatorWidth: indicator ? indicator.style.width : null,
      };
    })
  );

/** Pure: the single value every rendered bar agrees on, or null while they disagree / none exist. */
const agreedValue = (bars: BarSnapshot[]): number | null => {
  if (bars.length === 0) return null;
  const values = new Set(bars.map((bar) => bar.valueNow));
  if (values.size !== 1) return null;
  const [value] = [...values];
  return value;
};

/**
 * Polls until every rendered bar reports the same value AND that value satisfies
 * `matches`, then returns the snapshot that satisfied it. Polling on the progress
 * value itself is the synchronization point: card headlines are unusable for this
 * because the peeking cards render the next card's headline before it is current.
 */
const settledBars = async (
  page: Page,
  matches: (value: number) => boolean,
  message: string
): Promise<BarSnapshot[]> => {
  let captured: BarSnapshot[] = [];
  await expect
    .poll(
      async () => {
        captured = await readBars(page);
        const value = agreedValue(captured);
        return value !== null && matches(value);
      },
      { message, timeout: CARD_TIMEOUT, intervals: [100] }
    )
    .toBe(true);
  return captured;
};

/**
 * Asserts the determinate contract on every rendered bar and returns the value they
 * agree on: a 0..100 range, a numeric current value inside it, and — the point of
 * the change — a painted width that is exactly that value.
 */
const assertDeterminate = (bars: BarSnapshot[], context: string): number => {
  expect(bars.length, `${context}: at least one progress bar should be rendered`).toBeGreaterThan(0);

  for (const bar of bars) {
    expect(bar.valueMin, `${context}: aria-valuemin`).toBe("0");
    expect(bar.valueMax, `${context}: aria-valuemax`).toBe("100");
    expect(bar.valueNow, `${context}: aria-valuenow should be numeric`).not.toBeNull();
    const value = bar.valueNow as number;
    expect(value, `${context}: aria-valuenow should be within the declared range`).toBeGreaterThanOrEqual(0);
    expect(value, `${context}: aria-valuenow should be within the declared range`).toBeLessThanOrEqual(100);
    expect(
      bar.indicatorWidth,
      `${context}: the painted indicator width must equal aria-valuenow (${value.toString()})`
    ).toBe(`${value.toString()}%`);
  }

  const value = agreedValue(bars);
  expect(value, `${context}: all rendered progress bars must report the same progress`).not.toBeNull();
  return value as number;
};

/**
 * Clicks through `steps` cards, asserting after each one that the reported progress
 * strictly increased and still matches the painted width. Returns the value observed
 * after every step.
 */
const walkForward = async (page: Page, steps: number, startValue: number): Promise<number[]> => {
  const observed: number[] = [];
  let previous = startValue;

  for (let step = 1; step <= steps; step++) {
    await advanceButton(page).click({ timeout: ACTION_TIMEOUT });
    const bars = await settledBars(
      page,
      (value) => value > previous,
      `progress should advance past ${previous.toString()}% on step ${step.toString()}`
    );
    previous = assertDeterminate(bars, `step ${step.toString()}`);
    observed.push(previous);
  }

  return observed;
};

test.describe("Survey progress accessibility @slow", () => {
  let stackedUrl: string | undefined;

  test.beforeEach(async ({ users }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    stackedUrl = `/s/${await seedProgressSurvey(user.workspaceId, user.id)}`;
  });

  test("progress advances with determinate semantics that match the painted width", async ({ page }) => {
    await page.goto(stackedUrl ?? "");

    // The bar reaches assistive tech by role AND name, not just as raw attributes.
    const namedBars = page.getByRole("progressbar", { name: PROGRESS_LABEL });
    await expect(namedBars.first(), "progress bar should expose its accessible name").toBeVisible({
      timeout: CARD_TIMEOUT,
    });

    // Welcome card: no progress made yet.
    const welcomeBars = await settledBars(page, (value) => value === 0, "welcome card should report 0%");
    expect(assertDeterminate(welcomeBars, "welcome card")).toBe(0);
    expect(await namedBars.count(), "every rendered progress bar should carry the accessible name").toBe(
      welcomeBars.length
    );

    // Walk to the ending card; each step must move the value up and keep it pinned
    // to the painted width.
    const observed = await walkForward(page, WALK_STEPS, 0);

    await expect(page.getByText(ENDING_HEADLINE), "walk should reach the ending card").toBeVisible({
      timeout: CARD_TIMEOUT,
    });
    expect(observed.at(-1), "the ending card should report a complete survey").toBe(100);
  });
});
