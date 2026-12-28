import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, expect, test } from "vitest";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * The VPAT finding "forms themselves have no titles" (ENG-2334): the survey is a named form landmark,
 * and its instructions — shown once on the welcome card — stay referenced on every page after it.
 * The document-title half, which crosses the bundle into the host page, stays in
 * `apps/web/playwright/survey-page-title.spec.ts`.
 */
const INSTRUCTIONS = "Answer honestly, there are no wrong answers.";
const INSTRUCTIONS_ID = "fb__survey-instructions";

afterEach(() => {
  cleanup();
});

const renderInstructionsSurvey = (welcomeCardEnabled: boolean) => {
  renderSurvey(
    buildSurvey({
      name: "Instructions survey",
      welcomeCard: {
        enabled: welcomeCardEnabled,
        headline: i18n("Welcome"),
        subheader: i18n(INSTRUCTIONS),
        timeToFinish: false,
        showResponseCount: false,
      },
      elements: [
        {
          id: "q1",
          type: "openText",
          headline: i18n("What brought you here?"),
          required: false,
          inputType: "text",
        },
      ],
    })
  );
};

test("a disabled welcome card supplies neither instructions nor a form description", async () => {
  renderInstructionsSurvey(false);

  const form = await screen.findByRole("form", { name: "Instructions survey" });
  await screen.findByText("What brought you here?");
  expect(form.hasAttribute("aria-describedby")).toBe(false);
  expect(document.getElementById(INSTRUCTIONS_ID)).toBeNull();
});

test("the survey is a named form landmark whose instructions persist past the welcome card", async () => {
  renderInstructionsSurvey(true);

  const form = await screen.findByRole("form", { name: "Instructions survey" });
  expect(form.id).toBe("fbjs");
  expect(form.getAttribute("aria-describedby")).toBe(INSTRUCTIONS_ID);

  const instructions = (): HTMLElement[] => Array.from(document.querySelectorAll(`#${INSTRUCTIONS_ID}`));
  await waitFor(() => expect(instructions()).toHaveLength(1));
  expect(instructions()[0].textContent).toContain(INSTRUCTIONS);

  // Persistence is the requirement: past the welcome card the region is still there, and still
  // singular — the stacked layout keeps several cards mounted, and a duplicated id would break the
  // aria-describedby reference.
  fireEvent.click(navButton("common.next"));
  await waitFor(() => expect(screen.getAllByText("What brought you here?").length).toBeGreaterThan(0));
  expect(instructions()).toHaveLength(1);
  expect(instructions()[0].textContent).toContain(INSTRUCTIONS);
  expect(form.getAttribute("aria-describedby")).toBe(INSTRUCTIONS_ID);
});
