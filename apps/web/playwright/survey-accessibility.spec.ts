import AxeBuilder from "@axe-core/playwright";
import { type Locator, type Page, expect } from "@playwright/test";
import { logger } from "@formbricks/logger";
import { test } from "./lib/fixtures";
import {
  A11Y_ANSWERED_STATES_SURVEY_NAME,
  A11Y_SURVEY_NAME,
  CAL_EMBED_ORIGIN,
  CAL_HEADLINE,
  CTA_EXTERNAL_BUTTON_LABEL,
  CTA_EXTERNAL_HEADLINE,
  DATE_HEADLINE,
  ENDING_CARD_HEADLINE,
  FILE_UPLOAD_HEADLINE,
  OPEN_TEXT_HEADLINE,
  SINGLE_SELECT_HEADLINE,
  type SeededAccessibilitySurveys,
  WELCOME_CARD_HEADLINE,
  seedAccessibilitySurveys,
} from "./utils/accessibility";
import { mockStorageUploads } from "./utils/helper";
import { configuredAppUrl } from "./utils/sdk-host-page";

/**
 * Accessibility gate for the rendered link survey (axe-core).
 *
 * Self-seeds + publishes a kitchen-sink survey, then walks every question card in
 * five variants (desktop / mobile, forced-colors, dark, and a multi-language RTL pass)
 * and asserts zero WCAG 2.1 / 2.2 AA violations. The desktop walk also scans the
 * empty-submit and back-navigation states and asserts the heading structure on its way. Tablet
 * and reduced-motion walks were dropped (ENG-7517): both scanned the same DOM as the
 * desktop walk. A silent stall fails the test rather than passing as "clean":
 * the walker proves it advanced and reached the ending card.
 *
 * Another variant scans the second, "answered states" fixture (ENG-1298): the cards
 * whose DOM only exists after an interaction, which the walker — which scans each card
 * once, before answering it — structurally cannot reach, plus the Cal.com scheduler
 * wrapper, which cannot live in the kitchen sink at all.
 *
 * Tagged @slow — it provisions surveys and walks them across many variants. It runs
 * in the standard `pnpm test:e2e` job (testMatch **\/*.spec.ts); the tag is metadata
 * only and does not exclude it from discovery.
 */

// Only WCAG 2.1 / 2.2 A + AA conformance tags fail the build. These are the levels
// we commit to for the survey surface. Each spec version's A and AA tags are listed
// separately because axe tags rules with exactly one of them (e.g. `wcag22a` rules
// are NOT also tagged `wcag22aa`).
const FAIL_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

// Everything else axe can emit is informational here: opinionated best-practice
// rules, experimental checks, and other standards (ACT, US Section 508, EN 301 549)
// that overlap with — but are not — our WCAG 2.1/2.2 AA commitment. We still RUN
// them and log any findings as warnings so regressions are visible, but they do not
// fail the build.
const WARN_TAGS = ["best-practice", "experimental", "ACT", "section508", "EN-301-549"];

/**
 * Documented allowlist — the ONLY violations we knowingly tolerate. Each entry is a
 * specific, justified, third-party or known-issue item; keep this minimal. Anything
 * not listed here that violates a FAIL_TAG rule is a real regression and fails the
 * build. A finding is suppressed only when its rule id matches AND at least one
 * failing-node target matches one of the `targets` substrings, so the allowlist
 * cannot accidentally hide unrelated violations of the same rule.
 */
interface AllowlistEntry {
  ruleId: string;
  targets: string[];
  justification: string;
}

// Currently empty: every violation the suite found was fixed at the source instead
// (file-upload dropzone restructure, branding contrast), and the Cal.com third-party
// iframe needs no entry because it never renders — the answered-states walk blocks the
// embed origin and asserts the container stayed empty, so only our own wrapper is
// graded. Add entries only for justified wontfixes.
const ALLOWLIST: AllowlistEntry[] = [];

type ViolationRow = {
  variant: string;
  card: string;
  id: string;
  impact: string;
  help: string;
  target: string;
  helpUrl: string;
};

const CARD_TIMEOUT = 15_000;
const ACTION_TIMEOUT = 8_000;
const MAX_STEPS = 25;

// The file the answered-states walk attaches to the (required) file-upload card. Built in
// memory rather than read from disk so the spec owns its own fixture, and a type the storage API
// allows: the survey refuses any other before uploading (SVG is not one). The name is asserted
// exactly against the delete control's accessible name, which the app derives from the stored file
// name — so it must survive the upload round-trip unchanged.
const UPLOAD_FIXTURE_FILE_NAME = "a11y-answered-states.txt";
const UPLOAD_FIXTURE_BODY = Buffer.from("Answered-states upload fixture", "utf8");

const isAllowlisted = (ruleId: string, target: string): boolean =>
  ALLOWLIST.some(
    (entry) =>
      entry.ruleId === ruleId &&
      entry.targets.some((needle) => target.toLowerCase().includes(needle.toLowerCase()))
  );

/**
 * Runs axe ONCE against the current page state over the union of fail + warn tags,
 * then partitions each violation by whether it carries a WCAG AA (FAIL_TAGS) tag.
 * AA violations are collected into `failSink` (minus allowlisted nodes); everything
 * else is logged as a warning only. A single `analyze()` is used because axe shares
 * one instance per page and cannot run concurrently.
 */
const scan = async (page: Page, variant: string, card: string, failSink: ViolationRow[]): Promise<void> => {
  const results = await new AxeBuilder({ page }).withTags([...FAIL_TAGS, ...WARN_TAGS]).analyze();

  for (const v of results.violations) {
    const isFailTag = v.tags.some((tag) => FAIL_TAGS.includes(tag));

    if (!isFailTag) {
      logger.warn(
        `[a11y warn][${variant}][${card}] ${v.id} (${v.impact ?? "n/a"}) — ${v.help} · ${v.nodes.length} node(s) · ${v.helpUrl}`
      );
      continue;
    }

    for (const node of v.nodes) {
      const target = node.target.join(" ");
      if (isAllowlisted(v.id, target)) {
        logger.warn(`[a11y allowlisted][${variant}][${card}] ${v.id} — ${target}`);
        continue;
      }
      failSink.push({
        variant,
        card,
        id: v.id,
        impact: v.impact ?? "unknown",
        help: v.help,
        target,
        helpUrl: v.helpUrl,
      });
    }
  }
};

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
const answerCurrentCard = async (card: Locator): Promise<void> => {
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

const getActiveCardId = async (page: Page): Promise<string | null> => {
  const card = activeCard(page).first();
  if ((await card.count()) === 0) return null;
  if (!(await card.isVisible().catch(() => false))) return null;
  return card.getAttribute("id");
};

const advanceButton = (card: Locator): Locator => advanceButtonIn(card);

// The ending card renders its (fixture-controlled) headline as an <h2>; that is a stable
// positive signal that the survey completed (unlike "no nav button", which is also briefly
// true during the 600ms card transition animation). Every card headline is an h2 — the survey
// name is the page's only h1 (ENG-2336) — so the ending is matched by its exact headline text.
// Endings are not language-patched, so this holds in the RTL variant too.
const endingCardLocator = (page: Page): Locator =>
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

const waitForCardSettled = (page: Page, cardId: string): Promise<void> =>
  waitForLocatorSettled(page.locator(`[id="${cardId}"]`).first());

/**
 * After clicking advance, wait for a STABLE next state: either a different active card
 * id confirmed on two consecutive polls (so we don't latch onto the mid-animation gap
 * where no nav button is focusable), or the ending card. Returns the new active card
 * id, or null when the ending card is reached.
 */
const waitForCardTransition = async (page: Page, fromCardId: string): Promise<string | null> => {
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
const openSurvey = async (page: Page, surveyUrl: string): Promise<void> => {
  await page.goto(surveyUrl, { waitUntil: "domcontentloaded" });
  await expect(activeCard(page).first(), "survey first card should render").toBeVisible({
    timeout: CARD_TIMEOUT,
  });
};

/**
 * Scans a card once it has settled, unless it was already scanned in this walk. The
 * welcome card (block index -1) is labelled clearly in scan output.
 */
const scanCardOnce = async (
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
const continueWalkAndScan = async (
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
const walkAndScan = async (
  page: Page,
  variant: string,
  surveyUrl: string,
  failSink: ViolationRow[]
): Promise<void> => {
  await openSurvey(page, surveyUrl);
  await continueWalkAndScan(page, variant, failSink, new Set<string>());
};

/** Advances from the rendered welcome card to the first question card; see `openFirstQuestionCard`. */
const advancePastWelcomeCard = async (page: Page): Promise<string> => {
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
const openFirstQuestionCard = async (page: Page, surveyUrl: string): Promise<string> => {
  await page.goto(surveyUrl, { waitUntil: "domcontentloaded" });
  return advancePastWelcomeCard(page);
};

/**
 * Aborts every request to the Cal.com embed origin, so the scheduler's third-party snippet
 * (packages/surveys cal-embed.tsx loads it from `https://cal.com/embed.js`) never runs and
 * never injects its cross-origin iframe.
 *
 * This is what makes a `cal` card scannable unattended at all. Left unblocked, the card's
 * axe result would depend on external network and on markup Formbricks neither owns nor can
 * fix — the reason the kitchen-sink fixture excludes the type outright. Blocked, what renders
 * is exactly the wrapper that IS ours: headline, subheader, and the embed container. The test
 * asserts the container stayed iframe-free, so the scan cannot silently grade Cal.com's DOM.
 */
const blockCalEmbedRequests = async (page: Page): Promise<void> => {
  await page.route(
    (url) => url.hostname === CAL_EMBED_ORIGIN || url.hostname.endsWith(`.${CAL_EMBED_ORIGIN}`),
    (route) => route.abort()
  );
};

/**
 * Clicks the current card's advance button and waits for a stable next card, asserting that
 * one arrived. Used by the answered-states walk, which needs the next card's id to scope its
 * assertions — unlike `walkAndScan`, which only needs to know it moved.
 */
const advanceToNextCard = async (page: Page, fromCardId: string): Promise<string> => {
  const advance = advanceButton(page.locator(`[id="${fromCardId}"]`)).first();
  await expect(advance, `advance button should be present on ${fromCardId}`).toBeVisible({
    timeout: ACTION_TIMEOUT,
  });
  await advance.click({ timeout: ACTION_TIMEOUT });
  const nextCardId = await waitForCardTransition(page, fromCardId);
  expect(nextCardId, `advancing past ${fromCardId} should land on the next card`).toBeTruthy();
  return nextCardId ?? "";
};

const reportAndAssert = (variant: string, failSink: ViolationRow[]): void => {
  if (failSink.length > 0) {
    logger.error(`\n=== ${failSink.length} WCAG AA violation(s) for variant "${variant}" ===`);
    // eslint-disable-next-line no-console -- surfaces the full violation table in the test log
    console.table(failSink);
  }
  expect(
    failSink,
    `WCAG 2.1/2.2 AA violations found for variant "${variant}" — see the table logged above`
  ).toEqual([]);
};

const MOBILE_VIEWPORT = { width: 390, height: 844 };

test.describe("Survey accessibility (axe-core) @slow", () => {
  // Seeded once per WORKER process and reused by every test in it: seeding writes
  // straight through Prisma (no login / dashboard / API-key UI), and the tests only
  // read the published surveys — responses never mutate them — so re-seeding per
  // test would add no isolation, only time.
  let seeded: SeededAccessibilitySurveys | undefined;

  // beforeEach fills the cache before any test body runs; reading through this accessor
  // keeps that guarantee in the type system instead of narrowing at all 13 call sites.
  const surveys = (): SeededAccessibilitySurveys => {
    if (!seeded) throw new Error("accessibility surveys were not seeded");
    return seeded;
  };

  test.beforeEach(async ({ page, users }) => {
    await mockStorageUploads(page);
    seeded ??= await seedAccessibilitySurveys(users, configuredAppUrl());
  });

  /**
   * The desktop walk opens the kitchen sink once and, on its way to the ending card, also checks the
   * states the walker never reaches on its own: the first card's empty-submit validation and the
   * state back-navigation returns to, plus the heading structure (ENG-2336, WCAG 2.4.6). axe cannot
   * gate the headings: `page-has-heading-one` and `heading-order` are best-practice rules, so they
   * only WARN in this suite. The three things that can silently regress are asserted directly — the
   * single h1, the absence of a skipped level, and the two associations the heading wrapper had to
   * preserve (`htmlFor` on the nested label, and `headlineId` still naming the radiogroup through
   * aria-labelledby).
   */
  test("desktop: full walk has no WCAG AA violations", async ({ page }) => {
    test.setTimeout(180_000);
    const variant = "desktop";
    const violations: ViolationRow[] = [];
    const seenCards = new Set<string>();
    const widget = page.locator("#fbjs");
    let firstCardId = "";

    await test.step("welcome card: one h1 names the survey, the headline is an h2", async () => {
      await openSurvey(page, surveys().surveyUrl);

      // One h1 for the whole survey, carrying the survey name. Without it every card headline is an
      // orphaned h2 and heading navigation gives the respondent no idea what they are answering.
      await expect(widget.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(widget.getByRole("heading", { level: 1 })).toHaveText(A11Y_SURVEY_NAME);

      // Nothing deeper than h2 anywhere, so h1 -> h2 cannot become a skipped level.
      await expect(widget.locator("h3, h4, h5, h6")).toHaveCount(0);

      await expect(
        page.getByRole("heading", { level: 2, name: WELCOME_CARD_HEADLINE }),
        "welcome card headline should be an h2, not a styled div"
      ).toBeVisible();

      const welcomeCardId = await getActiveCardId(page);
      expect(welcomeCardId, "welcome card should be the active card").toBe("questionCard--1");
      await scanCardOnce(page, variant, welcomeCardId ?? "", seenCards, violations);
    });

    await test.step("first question card: the prompt is an h2 wrapping the input's label", async () => {
      firstCardId = await advancePastWelcomeCard(page);
      const firstCard = page.locator(`[id="${firstCardId}"]`);

      // Still exactly one h1 on a question card: the heading lives on the container, so the stacked
      // layout's peeking cards must not each contribute their own.
      await expect(widget.getByRole("heading", { level: 1 })).toHaveCount(1);

      // The open-text prompt is an h2 that WRAPS the <label> bound to the input. If a future refactor
      // turns the label itself into the heading, the input loses its accessible name — hence both
      // halves are asserted: the heading contains a real label[for], and the input resolves by label.
      const promptHeading = firstCard.getByRole("heading", { level: 2, name: OPEN_TEXT_HEADLINE });
      await expect(promptHeading).toBeVisible();
      await expect(promptHeading.locator("label[for]")).toHaveCount(1);
      await expect(firstCard.getByLabel(OPEN_TEXT_HEADLINE)).toBeVisible();

      await scanCardOnce(page, variant, firstCardId, seenCards, violations);
    });

    await test.step("empty-submit validation state has no WCAG AA violations", async () => {
      const firstCard = page.locator(`[id="${firstCardId}"]`);
      // Submit the (required) first card empty to surface validation error states.
      await advanceButton(firstCard).first().click({ timeout: ACTION_TIMEOUT });

      // The required-field error must keep us on the same card — assert no advance.
      await expect(firstCard).toBeVisible({ timeout: ACTION_TIMEOUT });
      expect(await getActiveCardId(page), "empty submit must not advance past the required first card").toBe(
        firstCardId
      );
      const emptySubmitViolations: ViolationRow[] = [];
      await waitForCardSettled(page, firstCardId);
      await scan(page, "desktop-empty-submit", "first-card-validation", emptySubmitViolations);
      reportAndAssert("desktop-empty-submit", emptySubmitViolations);
    });

    await test.step("the next card's radiogroup is named by its h2 headline", async () => {
      const firstCard = page.locator(`[id="${firstCardId}"]`);
      await answerCurrentCard(firstCard);
      await advanceButton(firstCard).first().click({ timeout: ACTION_TIMEOUT });
      await waitForCardTransition(page, firstCardId);

      // The single-select card's radiogroup is named through aria-labelledby pointing at the
      // headline id, which now sits on an element nested inside the h2.
      await expect(
        page.getByRole("radiogroup", { name: SINGLE_SELECT_HEADLINE }),
        "the radiogroup must still be named by its headline via aria-labelledby"
      ).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(page.getByRole("heading", { level: 2, name: SINGLE_SELECT_HEADLINE })).toBeVisible();
    });

    await test.step("back-navigation state has no WCAG AA violations", async () => {
      const backBtn = page.getByRole("button", { name: "Back" }).first();
      await expect(backBtn, "back button should be available after advancing").toBeVisible({
        timeout: ACTION_TIMEOUT,
      });
      await backBtn.click({ timeout: ACTION_TIMEOUT });

      // Assert we actually returned to the first card as the ACTIVE card (prove back-nav worked).
      await expect
        .poll(() => getActiveCardId(page), {
          message: "back navigation should return to the first question card",
          timeout: CARD_TIMEOUT,
        })
        .toBe(firstCardId);
      const backNavViolations: ViolationRow[] = [];
      await waitForCardSettled(page, firstCardId);
      await scan(page, "desktop-back-nav", "first-card-after-back", backNavViolations);
      reportAndAssert("desktop-back-nav", backNavViolations);
    });

    await test.step("the rest of the walk reaches the ending card", async () => {
      await continueWalkAndScan(page, variant, violations, seenCards);
    });

    reportAndAssert(variant, violations);
  });

  /**
   * Answered-state coverage (ENG-1298).
   *
   * The walks above scan each card exactly once, BEFORE answering it, and deliberately never
   * answer the file input — so the markup a card renders only AFTER an interaction has never
   * reached axe. This scans that markup on the second fixture, one card per state:
   *
   * - the SELECTED day cell, whose `bg-brand` + `text-primary-foreground` pairing is chosen for
   *   contrast in packages/survey-ui but has never been measured by axe;
   * - the external CTA's in-card link button, a branch the kitchen sink never renders because it
   *   sets `buttonExternal: false`;
   * - the uploaded-file chip and its delete control, with the dropzone gone (single-file mode
   *   hides the uploader once a file is attached);
   * - the Cal.com scheduler wrapper, which cannot live in the kitchen sink at all.
   *
   * Every state is asserted BEFORE it is scanned, so a click that silently did nothing fails
   * here instead of being reported as clean — the same rule the walker's stall detection applies.
   *
   * One test, desktop only. These are card-local DOM states, so a second viewport, theme or
   * direction would re-scan the same nodes for the price of another full walk.
   */
  test("answered states: selected date, external CTA, uploaded file and scheduler wrapper have no WCAG AA violations", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await blockCalEmbedRequests(page);

    const variant = "answered-states";
    const violations: ViolationRow[] = [];
    let cardId = "";

    await test.step("selected day cell", async () => {
      cardId = await openFirstQuestionCard(page, surveys().answeredStatesSurveyUrl);
      const card = page.locator(`[id="${cardId}"]`);
      await expect(
        card.getByRole("heading", { level: 2, name: DATE_HEADLINE }),
        "the answered-states walk should open on the date card"
      ).toBeVisible({ timeout: CARD_TIMEOUT });

      // The single-h1 contract (ENG-2336) is asserted on the kitchen sink further down, but it is
      // a per-survey property of the renderer, so hold the second fixture to it here too.
      await expect(
        page.locator("#fbjs").getByRole("heading", { level: 1 }),
        "the answered-states survey should expose its name as the page's one h1"
      ).toHaveText(A11Y_ANSWERED_STATES_SURVEY_NAME);

      await answerCurrentCard(card);
      // Asserted through `aria-selected` rather than the styling hook: it is what a screen reader
      // consumes, and it is the state whose brand-on-brand contrast this scan exists to measure.
      await expect(
        card.getByRole("gridcell", { selected: true }),
        "a day must be exposed as selected before the selected-day state can be scanned"
      ).toHaveCount(1);
      await waitForCardSettled(page, cardId);
      await scan(page, variant, "date-day-selected", violations);
    });

    await test.step("external CTA button", async () => {
      cardId = await advanceToNextCard(page, cardId);
      const card = page.locator(`[id="${cardId}"]`);
      await expect(
        card.getByRole("heading", { level: 2, name: CTA_EXTERNAL_HEADLINE }),
        "the date card should advance to the external CTA card"
      ).toBeVisible({ timeout: CARD_TIMEOUT });
      // The extra in-card button is the whole point of this card, so assert it rendered. It is
      // never clicked: it opens a new tab.
      await expect(
        card.getByRole("button", { name: CTA_EXTERNAL_BUTTON_LABEL }),
        "the external CTA button should render, named by its ctaButtonLabel"
      ).toBeVisible({ timeout: ACTION_TIMEOUT });
      await waitForCardSettled(page, cardId);
      await scan(page, variant, "cta-external-button", violations);
    });

    await test.step("attached file", async () => {
      cardId = await advanceToNextCard(page, cardId);
      const card = page.locator(`[id="${cardId}"]`);
      await expect(
        card.getByRole("heading", { level: 2, name: FILE_UPLOAD_HEADLINE }),
        "the CTA card should advance to the file upload card"
      ).toBeVisible({ timeout: CARD_TIMEOUT });

      await card.locator('input[type="file"]').setInputFiles({
        name: UPLOAD_FIXTURE_FILE_NAME,
        mimeType: "text/plain",
        buffer: UPLOAD_FIXTURE_BODY,
      });

      // The delete control only exists once a file is attached, and its accessible name IS the
      // stored file name — so one assertion proves both that the mocked upload landed and that the
      // control a respondent needs in order to undo it says which file it removes.
      await expect(
        card.getByRole("button", { name: `Delete ${UPLOAD_FIXTURE_FILE_NAME}`, exact: true }),
        "the attached file should render one delete control named after it"
      ).toHaveCount(1);
      await waitForCardSettled(page, cardId);
      await scan(page, variant, "file-upload-attached", violations);
    });

    await test.step("scheduler wrapper", async () => {
      // The upload card is REQUIRED, so landing here at all proves the upload produced a response.
      cardId = await advanceToNextCard(page, cardId);
      const card = page.locator(`[id="${cardId}"]`);
      await expect(
        card.getByRole("heading", { level: 2, name: CAL_HEADLINE }),
        "a required file upload must accept the mocked upload and advance to the scheduler card"
      ).toBeVisible({ timeout: CARD_TIMEOUT });

      // Not a markup check but a scope check: if the embed ever loads, this scan silently starts
      // grading Cal.com's DOM, which nobody here can fix. Fail loudly instead.
      const calContainer = card.locator('[id^="cal-embed-"]');
      await expect(calContainer, "the scheduler wrapper should render").toHaveCount(1);
      await expect(
        calContainer.locator("iframe"),
        "the third-party Cal.com embed must stay blocked: this scan covers our wrapper only"
      ).toHaveCount(0);
      await waitForCardSettled(page, cardId);
      await scan(page, variant, "cal-scheduler-wrapper", violations);
    });

    await test.step("reaches the ending card", async () => {
      // `advanceToNextCard` is not reused here: the next state is the ending card, which has no
      // card id of its own, so it would fail that helper's "landed on the next card" assertion.
      await advanceButton(page.locator(`[id="${cardId}"]`))
        .first()
        .click({ timeout: ACTION_TIMEOUT });
      await waitForCardTransition(page, cardId);
      await expect(
        endingCardLocator(page).first(),
        "the answered-states walk should reach the ending card"
      ).toBeVisible({ timeout: CARD_TIMEOUT });
    });

    reportAndAssert(variant, violations);
  });

  test("mobile: full walk has no WCAG AA violations", async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(MOBILE_VIEWPORT);
    const violations: ViolationRow[] = [];
    await walkAndScan(page, "mobile", surveys().surveyUrl, violations);
    reportAndAssert("mobile", violations);
  });

  test("forced-colors (high contrast): full walk has no WCAG AA violations", async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ forcedColors: "active" });
    const violations: ViolationRow[] = [];
    await walkAndScan(page, "forced-colors", surveys().surveyUrl, violations);
    reportAndAssert("forced-colors", violations);
  });

  test.describe("dark color scheme", () => {
    test.use({ colorScheme: "dark" });

    test("dark mode: full walk has no WCAG AA violations", async ({ page }) => {
      test.setTimeout(180_000);
      const violations: ViolationRow[] = [];
      await walkAndScan(page, "dark", surveys().surveyUrl, violations);
      reportAndAssert("dark", violations);
    });
  });

  test("rtl multi-language (Arabic): full walk has no WCAG AA violations", async ({ page }) => {
    test.setTimeout(180_000);
    // Confirm the survey actually renders right-to-left before scanning, so this
    // variant genuinely exercises RTL rather than silently falling back to LTR.
    await page.goto(surveys().rtlSurveyUrl, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[dir="rtl"]').first(), "survey should render RTL for ?lang=ar").toBeVisible({
      timeout: CARD_TIMEOUT,
    });
    const violations: ViolationRow[] = [];
    await walkAndScan(page, "rtl-arabic", surveys().rtlSurveyUrl, violations);
    reportAndAssert("rtl-arabic", violations);
  });
});
