import { type Locator, type Page, expect } from "@playwright/test";
import { ENDING_CARD_HEADLINE } from "./accessibility";
import { type ViolationRow, scan } from "./accessibility-scan";

export const CARD_TIMEOUT = 15_000;
export const ACTION_TIMEOUT = 8_000;
const MAX_STEPS = 25;

/**
 * Selects a radio/checkbox control regardless of how it is implemented. All survey
 * choice controls render a native, visually-hidden (sr-only) `<input>` wrapped in a
 * visible `<label>`; the input itself never passes Playwright's actionability checks,
 * so we click the wrapping label — the same thing a real pointer user does. Non-input
 * role="radio"/"checkbox" elements (if any) are clicked directly.
 */
const selectControl = async (control: Locator): Promise<void> => {
  if ((await control.count()) === 0) return;
  const tagName = await control.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
  if (tagName === "input") {
    const label = control.locator("xpath=ancestor::label[1]");
    if ((await label.count()) > 0) {
      await label.click({ timeout: ACTION_TIMEOUT });
    }
  } else {
    await control.click({ timeout: ACTION_TIMEOUT });
  }
};

/**
 * Answers every answerable control on the current card so the walker can advance.
 * Single-select, multi-select, rating and matrix all render native, visually-hidden
 * inputs wrapped in visible labels (one radio group per matrix ROW, keyed by the
 * input `name`); ranking is a set of "Add … to ranking" buttons. File upload is an
 * optional card we intentionally skip answering but still advance past.
 */
export const answerCurrentCard = async (card: Locator): Promise<void> => {
  // Text-like inputs (open text, "other" fields). Skip file inputs.
  const textInputs = card.locator(
    'input:not([type="hidden"]):not([type="file"]):not([type="radio"]):not([type="checkbox"]):not([type="button"]):not([type="submit"]), textarea'
  );
  const textCount = await textInputs.count();
  for (let i = 0; i < textCount; i++) {
    const input = textInputs.nth(i);
    if (!(await input.isVisible().catch(() => false))) continue;
    if (await input.inputValue().catch(() => "")) continue;
    const type = (await input.getAttribute("type")) ?? "text";
    const value = type === "email" ? "test@example.com" : type === "number" ? "5" : "Test answer";
    await input.fill(value, { timeout: ACTION_TIMEOUT });
  }

  // All choice questions render native radios grouped by their `name` attribute:
  // single-select and rating are one group per card, and the matrix is one group per
  // ROW (with no radiogroup role on the row). Answering the first radio of every
  // distinct name therefore satisfies each matrix row as well as the simple groups.
  const nativeRadios = card.locator('input[type="radio"]');
  const radioNames: string[] = await nativeRadios.evaluateAll((els) => [
    ...new Set(els.map((el) => (el as HTMLInputElement).name)),
  ]);
  for (const name of radioNames) {
    await selectControl(card.locator(`input[type="radio"][name="${name}"]`).first());
  }
  if (radioNames.length === 0) {
    // Fallback for any non-native role="radio" implementation.
    await selectControl(card.getByRole("radio").first());
  }

  // Multi-select / consent expose role="checkbox".
  const checkboxes = card.getByRole("checkbox");
  const checkboxCount = await checkboxes.count();
  for (let i = 0; i < checkboxCount; i++) {
    await selectControl(checkboxes.nth(i));
  }

  // Ranking: click each "Add … to ranking" button in order.
  const rankingButtons = card.getByRole("button", { name: /^Add .+ to ranking$/ });
  const rankCount = await rankingButtons.count();
  for (let i = 0; i < rankCount; i++) {
    // The list re-renders as items move into the ranked column, so re-query the
    // first remaining "Add" button each iteration.
    const next = card.getByRole("button", { name: /^Add .+ to ranking$/ }).first();
    if ((await next.count()) === 0) break;
    await next.click({ timeout: ACTION_TIMEOUT });
  }

  // Picture selection: choices render as clickable images inside the card.
  const pictureChoice = card
    .locator('label:has(img), [role="button"]:has(img)')
    .filter({ hasNot: card.locator('[aria-label*="Powered"]') })
    .first();
  if (await pictureChoice.isVisible().catch(() => false)) {
    await pictureChoice.click({ timeout: ACTION_TIMEOUT });
  }

  // Date picker: the calendar renders inline (no trigger to open). Click an enabled
  // day cell button directly. Skip the first/last grid buttons to avoid out-of-month
  // padding days, then fall back to any enabled day if needed.
  const dayCells = card.getByRole("gridcell").locator("button:not([disabled])");
  const dayCount = await dayCells.count();
  if (dayCount > 0) {
    const preferredIndex = dayCount > 10 ? 10 : 0;
    const target = dayCells.nth(preferredIndex);
    if (await target.isVisible().catch(() => false)) {
      await target.click({ timeout: ACTION_TIMEOUT });
    }
  }
};

// Survey link surveys default to the "straight" card arrangement, which renders the
// active card plus up to three peeking cards sharing the same `questionCard-<idx>`
// id pattern. Peeking / transitioning cards still contain a nav button, but only the
// CURRENT card's nav button is focusable (`tabindex` 0); off-screen cards render it
// with `tabindex="-1"`. We therefore target the focusable nav button to find the
// active card, which avoids matching a peeking card such as `questionCard--1`.
//
// The advance button is matched by its accessible name. None of these fixtures sets a
// custom button label, so it is the renderer's own "Next" / "Finish" (packages/surveys
// locales `common.next` / `common.finish`), in English or, for the RTL variant, Arabic.
const ADVANCE_BUTTON_NAME = /^(Next|Finish|التالي|إنهاء)$/;

const advanceButtonIn = (scope: Page | Locator): Locator =>
  scope.getByRole("button", { name: ADVANCE_BUTTON_NAME }).and(scope.locator(':not([tabindex="-1"])'));

const advanceButtonOnPage = (page: Page): Locator => advanceButtonIn(page);

const activeCard = (page: Page): Locator =>
  page.locator('[id^="questionCard-"]').filter({ has: advanceButtonOnPage(page) });

export const getActiveCardId = async (page: Page): Promise<string | null> => {
  const card = activeCard(page).first();
  if ((await card.count()) === 0) return null;
  if (!(await card.isVisible().catch(() => false))) return null;
  return card.getAttribute("id");
};

export const advanceButton = (card: Locator): Locator => advanceButtonIn(card);

// The ending card renders its (fixture-controlled) headline as an <h2>; that is a stable
// positive signal that the survey completed (unlike "no nav button", which is also briefly
// true during the 600ms card transition animation). Every card headline is an h2 — the survey
// name is the page's only h1 (ENG-2336) — so the ending is matched by its exact headline text.
// Endings are not language-patched, so this holds in the RTL variant too.
export const endingCardLocator = (page: Page): Locator =>
  page.getByRole("heading", { level: 2, name: ENDING_CARD_HEADLINE });

const isOnEndingCard = (page: Page): Promise<boolean> =>
  endingCardLocator(page)
    .first()
    .isVisible()
    .catch(() => false);

/**
 * True once `node`, its ancestors and its direct children are fully opaque and no finite animation inside
 * it is running. Runs in the page (passed to `evaluate`), so it must stay self-contained.
 *
 * The renderer fades cards in with `transition-opacity duration-500`; scanning mid-fade makes axe blend
 * the semi-transparent text into the background and report contrast failures that do not exist in the
 * settled UI. A just-selected date animates its text and background colours (`transition-all`) the same
 * way: measured mid-flight the pair fails AA although the settled one passes. Infinite animations
 * (spinners) never finish, so they are ignored. A stacked card starts its content wrapper (its child)
 * at opacity 0 and only fades it in 300 ms later, from a timer: until then nothing is animating, so the
 * children are checked too.
 */
function isSettled(node: HTMLElement): boolean {
  const isOpaque = (el: Element) => getComputedStyle(el).opacity === "1";
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    if (!isOpaque(el)) return false;
  }
  if (!Array.from(node.children).every(isOpaque)) return false;
  return node
    .getAnimations({ subtree: true })
    .every(
      (animation) =>
        animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity
    );
}

/**
 * Waits until `locator` is settled (see `isSettled`). A timeout is not an error here: the caller's
 * assertions decide. Ending cards are addressed by role and heading because peeking cards carry
 * identical markup, so a plain CSS selector could settle on the wrong one.
 */
const waitForLocatorSettled = async (locator: Locator): Promise<void> => {
  await expect
    .poll(() => locator.evaluate(isSettled, undefined, { timeout: 1000 }).catch(() => false), {
      timeout: 5000,
      intervals: [100],
    })
    .toBe(true)
    .catch(() => undefined);
};

export const waitForCardSettled = (page: Page, cardId: string): Promise<void> =>
  waitForLocatorSettled(page.locator(`[id="${cardId}"]`).first());

/**
 * After clicking advance, wait for a STABLE next state: either a different active card
 * id confirmed on two consecutive polls (so we don't latch onto the mid-animation gap
 * where no nav button is focusable), or the ending card. Returns the new active card
 * id, or null when the ending card is reached.
 */
export const waitForCardTransition = async (page: Page, fromCardId: string): Promise<string | null> => {
  let stableId: string | null = null;
  let stableHits = 0;
  let outcome: string | null | undefined;

  await expect
    .poll(
      async () => {
        if (await isOnEndingCard(page)) {
          outcome = null;
          return true;
        }
        const currentId = await getActiveCardId(page);
        if (currentId && currentId !== fromCardId) {
          if (currentId === stableId) {
            stableHits += 1;
          } else {
            stableId = currentId;
            stableHits = 1;
          }
          if (stableHits >= 2) {
            outcome = currentId;
            return true;
          }
        }
        return false;
      },
      { timeout: CARD_TIMEOUT, intervals: [150] }
    )
    .toBe(true)
    // Timeout is not an error here: mirror the previous behavior of falling back to
    // whatever card is currently active so the caller's stall detection decides.
    .catch(() => undefined);

  if (outcome !== undefined) return outcome;
  return getActiveCardId(page);
};

/**
 * Opens the survey and waits for its first active card. The welcome card is itself the
 * active card "questionCard--1" (welcome maps to block index -1 in the renderer) with a
 * focusable nav button, so the walk handles it exactly like a question card.
 */
export const openSurvey = async (page: Page, surveyUrl: string): Promise<void> => {
  await page.goto(surveyUrl, { waitUntil: "domcontentloaded" });
  await expect(activeCard(page).first(), "survey first card should render").toBeVisible({
    timeout: CARD_TIMEOUT,
  });
};

/**
 * Scans a card once it has settled, unless it was already scanned in this walk. The
 * welcome card (block index -1) is labelled clearly in scan output.
 */
export const scanCardOnce = async (
  page: Page,
  variant: string,
  cardId: string,
  seenCards: Set<string>,
  failSink: ViolationRow[]
): Promise<void> => {
  if (seenCards.has(cardId)) return;
  seenCards.add(cardId);
  await waitForCardSettled(page, cardId);
  await scan(page, variant, cardId === "questionCard--1" ? "welcome-card" : cardId, failSink);
};

/**
 * Walks from the current active card to the ending card, scanning every card not yet in
 * `seenCards`. The desktop walk starts it part-way, after its own steps on the first cards.
 */
export const continueWalkAndScan = async (
  page: Page,
  variant: string,
  failSink: ViolationRow[],
  seenCards: Set<string>
): Promise<void> => {
  let previousCardId: string | null = null;
  let repeatCount = 0;
  let reachedEnding = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    const cardId = await getActiveCardId(page);

    if (!cardId) {
      // No active question card (no nav button) — we are on the ending card.
      reachedEnding = true;
      break;
    }

    if (cardId === previousCardId) {
      repeatCount += 1;
      // A second pass over the same card without progress = stall. The required field
      // we could not satisfy is a genuine problem; do not silently pass.
      expect(
        repeatCount,
        `Walker stalled on ${cardId} for variant "${variant}" — could not advance past a required field`
      ).toBeLessThan(2);
    } else {
      repeatCount = 0;
      previousCardId = cardId;
    }

    const card = page.locator(`[id="${cardId}"]`);

    // Scan only once the fade-in has settled.
    await scanCardOnce(page, variant, cardId, seenCards, failSink);

    await answerCurrentCard(card);

    const advance = advanceButton(card).first();
    await expect(
      advance,
      `advance button should be present on ${cardId} for variant "${variant}"`
    ).toBeVisible({ timeout: ACTION_TIMEOUT });
    await advance.click({ timeout: ACTION_TIMEOUT });

    // Wait for a stable next state (new active card or ending card). If we reached the
    // ending card, stop walking.
    const nextCardId = await waitForCardTransition(page, cardId);
    if (nextCardId === null && (await isOnEndingCard(page))) {
      reachedEnding = true;
      break;
    }
  }

  // Anti-silent-stall: prove we walked through several distinct cards (welcome +
  // multiple questions) AND positively reached the ending card. A stall leaves us on
  // a question card and fails here rather than being reported as "clean".
  expect(seenCards.size, `Expected to walk through multiple cards for variant "${variant}"`).toBeGreaterThan(
    2
  );

  if (!reachedEnding) {
    reachedEnding = await isOnEndingCard(page);
  }
  expect(
    reachedEnding,
    `Walker did not reach the ending card for variant "${variant}" — a stall must fail, not pass as clean`
  ).toBe(true);

  // The ending card is the concrete proof of completion; scan it too (settled, so the
  // fade-in cannot skew axe's contrast math).
  await expect(
    endingCardLocator(page).first(),
    `ending card should be visible for variant "${variant}"`
  ).toBeVisible({ timeout: CARD_TIMEOUT });
  await waitForLocatorSettled(endingCardLocator(page).first());
  await scan(page, variant, "ending-card", failSink);
};

/**
 * Walks the survey from the welcome card to the ending card, scanning each step.
 * Asserts forward progress: if the same card id is seen on three consecutive steps
 * we treat it as a stall and FAIL (a stall must never be reported as "clean"). At
 * the end it asserts the ending card is reached, proving the walk completed.
 */
export const walkAndScan = async (
  page: Page,
  variant: string,
  surveyUrl: string,
  failSink: ViolationRow[]
): Promise<void> => {
  await openSurvey(page, surveyUrl);
  await continueWalkAndScan(page, variant, failSink, new Set<string>());
};

/** Advances from the rendered welcome card to the first question card; see `openFirstQuestionCard`. */
export const advancePastWelcomeCard = async (page: Page): Promise<string> => {
  const welcomeCard = activeCard(page).first();
  await expect(welcomeCard, "welcome card should render").toBeVisible({ timeout: CARD_TIMEOUT });
  const welcomeCardId = await welcomeCard.getAttribute("id");
  expect(welcomeCardId, "welcome card should have an id").toBeTruthy();

  await advanceButton(welcomeCard).first().click({ timeout: ACTION_TIMEOUT });

  const firstCardId = await waitForCardTransition(page, welcomeCardId ?? "");
  expect(firstCardId, "should land on the first question card after the welcome card").toBeTruthy();
  expect(firstCardId).not.toBe(welcomeCardId);
  return firstCardId ?? "";
};

/**
 * Opens the survey and advances past the welcome card, waiting for the card
 * transition to SETTLE before reading the active card id. Clicking Next and
 * immediately reading the active card would still see the welcome card
 * mid-animation, so the state walks use this instead of racing the transition.
 */
export const openFirstQuestionCard = async (page: Page, surveyUrl: string): Promise<string> => {
  await page.goto(surveyUrl, { waitUntil: "domcontentloaded" });
  return advancePastWelcomeCard(page);
};

/**
 * Clicks the current card's advance button and waits for a stable next card, asserting that
 * one arrived. Used by the answered-states walk, which needs the next card's id to scope its
 * assertions — unlike `walkAndScan`, which only needs to know it moved.
 */
export const advanceToNextCard = async (page: Page, fromCardId: string): Promise<string> => {
  const advance = advanceButton(page.locator(`[id="${fromCardId}"]`)).first();
  await expect(advance, `advance button should be present on ${fromCardId}`).toBeVisible({
    timeout: ACTION_TIMEOUT,
  });
  await advance.click({ timeout: ACTION_TIMEOUT });
  const nextCardId = await waitForCardTransition(page, fromCardId);
  expect(nextCardId, `advancing past ${fromCardId} should land on the next card`).toBeTruthy();
  return nextCardId ?? "";
};
