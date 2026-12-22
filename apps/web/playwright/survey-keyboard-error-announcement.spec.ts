import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { test } from "./lib/fixtures";
import { i18nValue } from "./utils/kitchen-sink";
import { type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { ENDING_HEADLINE, navButton } from "./utils/survey-keyboard-fixtures";

/* -------------------------------------------------------------------------- *
 * ENG-1292 — validation errors must be announced, not just painted: the error a
 * sighted user sees must reach a screen-reader user too. axe cannot catch this —
 * a static scan has no way to know that a message which appears after an event
 * was never announced — so these assertions ARE the regression guard.
 * -------------------------------------------------------------------------- */

/** The required-field message every element type renders (surveys locale `errors.please_fill_out_this_field`). */
const REQUIRED_ERROR = "Please fill out this field";
const OPEN_TEXT_HEADLINE = "What went wrong?";
const OTHER_DROPDOWN_HEADLINE = "Which plan are you on";
const OTHER_LABEL = "Something else";
const OTHER_PLACEHOLDER = "Tell us which plan";

interface SeededValidationSurvey {
  url: string;
  /** The open-text element id, so the spec can address its `${inputId}-error` region exactly. */
  openTextId: string;
}

/**
 * Survey for the error-announcement contract. The per-element-type wiring (group-level fieldsets,
 * consent, file upload, matrix, contact info, the "Other" box) and the modal's live regions are
 * attribute contracts covered by `packages/surveys/src/components/general/survey-error-announcement.test.tsx`;
 * this keeps the one that needs real focus.
 */
const seedValidationSurvey = async (
  workspaceId: string,
  createdBy: string
): Promise<SeededValidationSurvey> => {
  const openTextId = createId();

  const endings = [
    {
      id: createId(),
      type: "endScreen" as const,
      headline: i18nValue(ENDING_HEADLINE),
      subheader: i18nValue("We appreciate your feedback."),
    },
  ];

  const questions = [
    {
      id: openTextId,
      type: "openText",
      headline: i18nValue(OPEN_TEXT_HEADLINE),
      // A subheader gives the input a second aria-describedby token, so the spec
      // proves the error id is APPENDED to an existing description rather than
      // replacing it.
      subheader: i18nValue("Tell us as much as you like."),
      required: true,
      inputType: "text",
      charLimit: { enabled: false },
    },
    {
      // Second card: a required dropdown whose "Other" box is the invalid control to focus.
      id: createId(),
      type: "multipleChoiceSingle",
      displayType: "dropdown",
      headline: i18nValue(OTHER_DROPDOWN_HEADLINE),
      required: true,
      choices: [
        { id: createId(), label: i18nValue("Free") },
        { id: createId(), label: i18nValue("Pro") },
        // The renderer keys the free-text option off the literal choice id "other".
        { id: "other", label: i18nValue(OTHER_LABEL) },
      ],
      otherOptionPlaceholder: i18nValue(OTHER_PLACEHOLDER),
    },
  ];

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId: createdBy,
    name: "Validation announcement survey",
    elements: questions as unknown as TLegacyQuestions,
    endings,
    data: {
      // Off, so picking an option never submits the card before the test can.
      isAutoProgressingEnabled: false,
      welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
    },
  });

  return { url: `/s/${survey.id}`, openTextId };
};

/**
 * Resolves a control's aria-describedby IDREF list against the document.
 *
 * Asserting the attribute alone would pass against a dangling reference — an id
 * that points at nothing announces nothing, and that is precisely the state this
 * change could regress into. So every referenced id is looked up and reported
 * with the text a screen reader would actually read from it.
 *
 * Runs INSIDE the page (Playwright serializes it), so it must stay closure-free.
 */
const readDescription = (control: Element | null) => {
  if (!control) return null;
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return {
    tagName: control.tagName,
    ariaInvalid: control.getAttribute("aria-invalid"),
    ids,
    resolved: ids.map((id) => {
      const target = document.getElementById(id);
      return {
        id,
        exists: target !== null,
        text: target?.textContent?.trim() ?? null,
        ariaLive: target?.getAttribute("aria-live") ?? null,
        role: target?.getAttribute("role") ?? null,
      };
    }),
  };
};

/** …for whatever currently holds focus. */
const focusedControlDescription = async (page: Page) => {
  const active = await page.evaluateHandle(() => document.activeElement);
  try {
    return await page.evaluate(readDescription, active);
  } finally {
    await active.dispose();
  }
};

/** The live region for an element, addressed by the `${inputId}-error` call-site convention. */
const errorRegion = (page: Page, errorId: string) => page.locator(`[id="${errorId}"]`);

/** Whatever node currently declares itself described by that region (CSS `~=` matches one IDREF token). */
const controlDescribedBy = (page: Page, errorId: string) => page.locator(`[aria-describedby~="${errorId}"]`);

test.describe("Survey validation error announcement @slow", () => {
  // Seeded once per worker process and reused: the test only reads the published
  // survey (responses never mutate it), same rationale as `survey-keyboard.spec.ts`.
  let seeded: SeededValidationSurvey | undefined;

  test.beforeEach(async ({ users }) => {
    if (seeded) return;
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
    seeded = await seedValidationSurvey(user.workspaceId, user.id);
  });

  test("empty required submit announces the error through a live region that already existed", async ({
    page,
  }) => {
    if (!seeded) throw new Error("validation survey was not seeded");
    const { url, openTextId } = seeded;
    const errorId = `${openTextId}-input-error`;
    const input = page.locator(`[id="${openTextId}-input"]`);

    await page.goto(url);
    await expect(page.getByText(OPEN_TEXT_HEADLINE)).toBeVisible();
    await expect(input).toBeVisible();

    // AC2 — the region must pre-exist. A live region inserted together with its
    // message is not reliably announced, so mounting it only on error would look
    // correct on screen and stay silent in a screen reader.
    const region = errorRegion(page, errorId);
    await expect(region, `${errorId} should already be in the DOM before any submit`).toHaveCount(1);
    await expect(region, `${errorId} should render nothing while there is no error`).toBeEmpty();
    await expect(region).toHaveAttribute("aria-live", "polite");
    await expect(region).toHaveAttribute("aria-atomic", "true");
    await expect(controlDescribedBy(page, errorId), `nothing should point at ${errorId} yet`).toHaveCount(0);

    await navButton(page, "Next").click();

    // Still on the card, and the SAME node now carries the message: updated, not remounted.
    // Polite on purpose: focus moves to the invalid control at the same instant, and an
    // assertive region (or role="alert") would interrupt that announcement.
    await expect(page.getByText(OPEN_TEXT_HEADLINE)).toBeVisible();
    await expect(region, `${errorId} should announce the required error`).toHaveText(REQUIRED_ERROR);
    await expect(region).toHaveAttribute("aria-live", "polite");
    await expect(region, `${errorId} must not be an alert`).not.toHaveAttribute("role");
    await expect(region).toBeVisible();
    await expect(controlDescribedBy(page, errorId)).toHaveCount(1);

    // The failed control is flagged invalid and keeps its pre-existing description
    // token (the subheader) alongside the error one.
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAttribute("aria-describedby", new RegExp(`(^|\\s)${errorId}(\\s|$)`));
    await expect(input).toHaveAttribute(
      "aria-describedby",
      new RegExp(`(^|\\s)${openTextId}-input-description(\\s|$)`)
    );

    // The core proof: focus is on the invalid control and its aria-describedby
    // RESOLVES to a node whose text is the visible error message.
    await expect
      .poll(async () => (await focusedControlDescription(page))?.ariaInvalid, { timeout: 5000 })
      .toBe("true");
    const described = await focusedControlDescription(page);
    expect(described?.ids, "the focused control should point at its error region").toContain(errorId);
    expect(
      described?.resolved.every((target) => target.exists),
      `aria-describedby contains a dangling IDREF: ${JSON.stringify(described?.resolved)}`
    ).toBe(true);
    expect(
      described?.resolved.map((target) => target.text),
      "the described node must read out the visible error message"
    ).toContain(REQUIRED_ERROR);
    expect(described?.resolved.find((target) => target.id === errorId)?.ariaLive).toBe("polite");
    await expect(page.getByText(REQUIRED_ERROR)).toBeVisible();

    // Answering clears the announcement and the association, but keeps the region
    // mounted and ready for the next failure.
    await input.fill("The Next button did nothing at all");
    await expect(region).toBeEmpty();
    await expect(region).toHaveCount(1);
    await expect(input).not.toHaveAttribute("aria-invalid", "true");
    await expect(controlDescribedBy(page, errorId)).toHaveCount(0);

    // focusFirstControl prefers an invalid native control, and the dropdown trigger is a <button>, so a
    // failed submit lands on the empty "Other" box. On an open-text card the invalid input is also the
    // first control, so only a card like this one can tell the two apart; happy-dom cannot judge it.
    await test.step('a failed submit focuses the empty "Other" box, not the dropdown trigger', async () => {
      await navButton(page, "Next").click();
      await page.getByRole("button", { name: new RegExp(OTHER_DROPDOWN_HEADLINE) }).click();
      await page.getByRole("menuitemradio", { name: OTHER_LABEL }).click();
      const otherBox = page.getByPlaceholder(OTHER_PLACEHOLDER);
      await expect(otherBox).toBeVisible();

      await navButton(page, "Finish").click();
      await expect(otherBox).toBeFocused();
      await expect(otherBox).toHaveAttribute("aria-invalid", "true");
    });
  });
});
