import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import {
  A11Y_ANSWERED_STATES_SURVEY_NAME,
  A11Y_SURVEY_NAME,
  CAL_EMBED_ORIGIN,
  CAL_HEADLINE,
  CTA_EXTERNAL_BUTTON_LABEL,
  CTA_EXTERNAL_HEADLINE,
  DATE_HEADLINE,
  FILE_UPLOAD_HEADLINE,
  OPEN_TEXT_HEADLINE,
  SINGLE_SELECT_HEADLINE,
  type SeededAccessibilitySurveys,
  WELCOME_CARD_HEADLINE,
  seedAccessibilitySurveys,
} from "./utils/accessibility";
import { type ViolationRow, reportAndAssert, scan } from "./utils/accessibility-scan";
import { mockStorageUploads } from "./utils/helper";
import { configuredAppUrl } from "./utils/sdk-host-page";
import {
  ACTION_TIMEOUT,
  CARD_TIMEOUT,
  advanceButton,
  advancePastWelcomeCard,
  advanceToNextCard,
  answerCurrentCard,
  continueWalkAndScan,
  endingCardLocator,
  getActiveCardId,
  openFirstQuestionCard,
  openSurvey,
  scanCardOnce,
  waitForCardSettled,
  waitForCardTransition,
  walkAndScan,
} from "./utils/survey-card-walk";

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

// The file the answered-states walk attaches to the (required) file-upload card. Built in
// memory rather than read from disk so the spec owns its own fixture, and a type the storage API
// allows: the survey refuses any other before uploading (SVG is not one). The name is asserted
// exactly against the delete control's accessible name, which the app derives from the stored file
// name — so it must survive the upload round-trip unchanged.
const UPLOAD_FIXTURE_FILE_NAME = "a11y-answered-states.txt";
const UPLOAD_FIXTURE_BODY = Buffer.from("Answered-states upload fixture", "utf8");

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
