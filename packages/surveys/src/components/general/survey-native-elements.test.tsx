import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, expect, test } from "vitest";
import { buildSurvey, i18n, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * ENG-7900 — `jsx-a11y/prefer-tag-over-role`: where a native element does the job of an ARIA role,
 * the rendered survey uses the element. The roles a screen reader hears stay the same; only the tag
 * changes. The sites the rule still flags (the inline form root and both progress bars) say inline why
 * a native element cannot do their job.
 */

afterEach(() => {
  cleanup();
});

test("a modal survey is a native, open <dialog> that old SDKs can still find by role", async () => {
  const survey = buildSurvey({
    type: "app",
    elements: [{ id: "q1", type: "openText", headline: i18n("Anything else?"), required: false }],
  });
  const { container } = renderSurvey(survey, { mode: "modal", overlay: "dark" });

  const dialog = await screen.findByRole("dialog");
  expect(dialog.tagName).toBe("DIALOG");
  // Rendered with `open`, not through showModal(): a closed <dialog> is display:none, and showModal()
  // would move the card to the top layer and make the whole host page inert.
  expect((dialog as HTMLDialogElement).open).toBe(true);
  // Flutter SDKs from before onCardRectChange scrape this selector, and the renderer is fetched at runtime.
  expect(container.querySelector('#fbjs [role="dialog"][aria-modal="true"]')).toBe(dialog);
});

test("the dropdown's search field sits in a native <search> landmark", async () => {
  const survey = buildSurvey({
    elements: [
      {
        id: "q1",
        type: "multipleChoiceSingle",
        displayType: "dropdown",
        headline: i18n("Which city"),
        required: false,
        // More choices than SEARCH_THRESHOLD, so the menu renders its search field.
        choices: ["Berlin", "Paris", "Madrid", "Lisbon", "Vienna"].map((label) => ({
          id: label.toLowerCase(),
          label: i18n(label),
        })),
      },
    ],
  });
  renderSurvey(survey);

  const trigger = await screen.findByRole("button", { name: /Which city/ });
  // Radix opens its menu on pointerdown/keydown, not click.
  fireEvent.keyDown(trigger, { key: "Enter" });

  // By tag, not by role: happy-dom's role table predates <search>, which browsers expose as the
  // search landmark (checked in a real browser for the PR).
  const landmark = await waitFor(() => {
    const element = document.querySelector("search");
    if (!element) throw new Error("no <search> element rendered");
    return element;
  });
  expect(landmark.querySelector("input")).not.toBeNull();
  // Kept for browsers that predate the element, where an unknown <search> has no role.
  expect(landmark.getAttribute("role")).toBe("search");
});

test("the signature pad reports its state through a native <output>", async () => {
  const survey = buildSurvey({
    elements: [{ id: "q1", type: "signature", headline: i18n("Sign here"), required: false }],
  });
  renderSurvey(survey);

  const status = await screen.findByRole("status");
  expect(status.tagName).toBe("OUTPUT");
  expect(status.getAttribute("aria-live")).toBe("polite");
});
