import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, test } from "vitest";
import {
  buildSurvey,
  byId,
  describedBy,
  i18n,
  navButton,
  renderSurvey,
  resolveDescription,
  screen,
} from "./__fixtures__/rendered-survey";

/**
 * ENG-1292 — a validation error a sighted respondent sees must reach a screen-reader user too. axe
 * cannot catch this: a static scan has no way to know that a message which appears after an event
 * was never announced. These are the attribute half of that contract, for every error-capable element
 * type; the empty-required open-text case, which also needs real focus, stays in
 * `apps/web/playwright/survey-keyboard-error-announcement.spec.ts`.
 */

/** The required-field message every element type renders (surveys locale `errors.please_fill_out_this_field`). */
const REQUIRED_ERROR = "Please fill out this field";

afterEach(() => {
  cleanup();
});

/** A region that exists, is polite, and is silent: the state a live region must be in BEFORE the error. */
const expectSilentLiveRegion = (errorId: string): void => {
  const region = byId(errorId);
  expect(region, `${errorId} should already be in the DOM before any submit`).not.toBeNull();
  expect(region?.textContent, `${errorId} should render nothing while there is no error`).toBe("");
  expect(region?.getAttribute("aria-live")).toBe("polite");
  expect(region?.getAttribute("aria-atomic")).toBe("true");
  expect(describedBy(errorId), `nothing should point at ${errorId} yet`).toHaveLength(0);
};

/**
 * The announced state: the region carries the message and every control that resolves to it is
 * flagged invalid. `describedControls` is 1 for element types with a single invalid node and 2 for
 * the select types with "Other" open, where the group (or dropdown trigger) AND the free-text box
 * each need their own description.
 */
const expectAnnouncedError = (errorId: string, describedControls = 1): HTMLElement[] => {
  const region = byId(errorId);
  expect(region?.textContent, `${errorId} should announce the required error`).toBe(REQUIRED_ERROR);
  // Polite on purpose: focus moves to the invalid control at the same instant, and an assertive
  // region (or role="alert") would interrupt that announcement.
  expect(region?.getAttribute("aria-live")).toBe("polite");
  expect(region?.hasAttribute("role"), `${errorId} must not be an alert`).toBe(false);

  const controls = describedBy(errorId);
  expect(
    controls,
    `exactly ${describedControls.toString()} control(s) should be described by ${errorId}`
  ).toHaveLength(describedControls);
  for (const control of controls) {
    expect(control.getAttribute("aria-invalid")).toBe("true");
  }
  return controls;
};

describe("error-capable element types on one card", () => {
  const ids = {
    nps: "nps-element",
    ranking: "ranking-element",
    date: "date-element",
    pictureMulti: "picture-multi-element",
    consent: "consent-element",
    fileUpload: "file-upload-element",
    matrix: "matrix-element",
    contactInfo: "contact-info-element",
  };

  // A block holds many elements and validation runs over all of them, so a single empty submit
  // surfaces every error at once instead of needing a card per type. Auto-progress is off: a required
  // auto-progress element hides the submit button, and without one there is no empty submit to make.
  const survey = buildSurvey({
    blocks: [
      [
        {
          id: ids.nps,
          type: "nps",
          headline: i18n("How likely are you to recommend us?"),
          required: true,
          lowerLabel: i18n("Not likely"),
          upperLabel: i18n("Very likely"),
        },
        {
          id: ids.ranking,
          type: "ranking",
          headline: i18n("Rank these in order of importance"),
          required: true,
          choices: ["Speed", "Reliability", "Support"].map((label) => ({
            id: `rank-${label}`,
            label: i18n(label),
          })),
        },
        {
          id: ids.date,
          type: "date",
          headline: i18n("When did it happen?"),
          required: true,
          format: "M-d-y",
        },
        {
          id: ids.pictureMulti,
          type: "pictureSelection",
          headline: i18n("Pick the screenshots that match"),
          required: true,
          // allowMulti renders the <fieldset> branch; the single branch is a role="radiogroup".
          allowMulti: true,
          choices: [
            { id: "picture-a", imageUrl: "https://example.com/a.png" },
            { id: "picture-b", imageUrl: "https://example.com/b.png" },
          ],
        },
        {
          id: ids.consent,
          type: "consent",
          headline: i18n("Do you agree to participate?"),
          label: i18n("I agree"),
          required: true,
        },
        {
          id: ids.fileUpload,
          type: "fileUpload",
          headline: i18n("Upload supporting evidence"),
          required: true,
          allowMultipleFiles: false,
        },
        {
          id: ids.matrix,
          type: "matrix",
          headline: i18n("Rate each part of the experience"),
          required: true,
          shuffleOption: "none",
          rows: ["Setup", "Support"].map((label) => ({ id: `row-${label}`, label: i18n(label) })),
          columns: ["Poor", "Good"].map((label) => ({ id: `column-${label}`, label: i18n(label) })),
        },
        {
          id: ids.contactInfo,
          type: "contactInfo",
          headline: i18n("How can we contact you?"),
          required: true,
          firstName: { show: true, required: false, placeholder: i18n("First name") },
          lastName: { show: false, required: false, placeholder: i18n("Last name") },
          email: { show: true, required: true, placeholder: i18n("Email") },
          phone: { show: false, required: false, placeholder: i18n("Phone") },
          company: { show: false, required: false, placeholder: i18n("Company") },
        },
      ],
    ],
  });

  const submitEmpty = async (): Promise<void> => {
    renderSurvey(survey);
    await screen.findAllByText("Rate each part of the experience");
    for (const id of Object.values(ids)) expectSilentLiveRegion(`${id}-error`);
    fireEvent.click(navButton("common.finish"));
    await waitFor(() => expect(byId(`${ids.nps}-error`)?.textContent).toBe(REQUIRED_ERROR));
  };

  test("group-level element types announce on a native fieldset", async () => {
    await submitEmpty();

    for (const id of [ids.nps, ids.ranking, ids.date, ids.pictureMulti]) {
      const [control] = expectAnnouncedError(`${id}-error`);
      // These four flag the invalid state on a grouping element rather than a native control; date
      // specifically moved from `div role="group"` to a real fieldset.
      expect(control.tagName, `${id} should expose its invalid state on a native fieldset`).toBe("FIELDSET");
      expect(control.getAttribute("aria-describedby")).toBe(`${id}-error`);
    }
  });

  test("consent, file upload, matrix and contact info keep their announcement wiring", async () => {
    await submitEmpty();

    const [consent] = expectAnnouncedError(`${ids.consent}-error`);
    expect(consent).toBe(screen.getByRole("checkbox", { name: "I agree" }));
    expect(consent.getAttribute("aria-describedby")).toBe(`${ids.consent}-error`);

    const [fileInput] = expectAnnouncedError(`${ids.fileUpload}-error`);
    expect(fileInput.tagName).toBe("INPUT");
    expect(fileInput.getAttribute("type")).toBe("file");

    const [matrix] = expectAnnouncedError(`${ids.matrix}-error`);
    expect(matrix.tagName).toBe("FIELDSET");

    // Contact and address elements share one message across several inputs. The live region must
    // announce it, but no individual field may inherit a description that could belong to a sibling.
    const contactRegion = byId(`${ids.contactInfo}-error`);
    expect(contactRegion?.textContent).toBe(REQUIRED_ERROR);
    expect(contactRegion?.getAttribute("aria-live")).toBe("polite");
    expect(contactRegion?.hasAttribute("role")).toBe(false);
    expect(describedBy(`${ids.contactInfo}-error`)).toHaveLength(0);

    const firstName = screen.getByRole("textbox", { name: "First name" });
    expect(firstName.getAttribute("aria-invalid")).toBe("true");
    expect(firstName.hasAttribute("aria-describedby")).toBe(false);
  });
});

/**
 * The "Other" free-text box is the one control whose invalid state has no other route to a screen
 * reader. Its enclosing fieldset (list variant) or its dropdown trigger does carry aria-describedby,
 * but per accname an ancestor's description is NOT part of a descendant's — so focusing the box
 * announced "invalid" with no reason. Both select types ship their own copy of that input in both
 * display variants, so all four share one card.
 */
describe('the "Other" free-text box', () => {
  interface OtherVariant {
    key: string;
    type: "multipleChoiceSingle" | "multipleChoiceMulti";
    displayType: "list" | "dropdown";
    headline: string;
  }

  const VARIANTS: OtherVariant[] = [
    { key: "single-dropdown", type: "multipleChoiceSingle", displayType: "dropdown", headline: "Which plan" },
    { key: "single-list", type: "multipleChoiceSingle", displayType: "list", headline: "Which city" },
    {
      key: "multi-dropdown",
      type: "multipleChoiceMulti",
      displayType: "dropdown",
      headline: "Which features",
    },
    { key: "multi-list", type: "multipleChoiceMulti", displayType: "list", headline: "Which channels" },
  ];
  const otherLabel = (variant: OtherVariant) => `Other ${variant.key}`;
  const otherPlaceholder = (variant: OtherVariant) => `Specify ${variant.key}`;
  const errorId = (variant: OtherVariant) => `${variant.key}-error`;
  const isMulti = (variant: OtherVariant) => variant.type === "multipleChoiceMulti";

  const survey = buildSurvey({
    blocks: [
      VARIANTS.map((variant) => ({
        id: variant.key,
        type: variant.type,
        displayType: variant.displayType,
        headline: i18n(variant.headline),
        required: true,
        choices: [
          { id: `${variant.key}-a`, label: i18n(`A ${variant.key}`) },
          { id: `${variant.key}-b`, label: i18n(`B ${variant.key}`) },
          // The renderer keys the free-text option off the literal choice id "other".
          { id: "other", label: i18n(otherLabel(variant)) },
        ],
        otherOptionPlaceholder: i18n(otherPlaceholder(variant)),
      })),
    ],
  });

  /**
   * The list variant names the box with the option label; the dropdown variant carries no label, so
   * a browser names it from the placeholder (which dom-accessibility-api does not model).
   */
  const otherBox = (variant: OtherVariant): HTMLElement =>
    variant.displayType === "list"
      ? screen.getByRole("textbox", { name: otherLabel(variant) })
      : screen.getByPlaceholderText(otherPlaceholder(variant));

  const selectOther = async (variant: OtherVariant): Promise<HTMLElement> => {
    const name = otherLabel(variant);
    if (variant.displayType === "dropdown") {
      const trigger = screen.getByRole("button", { name: new RegExp(variant.headline) });
      // Radix opens its menu on pointerdown/keydown, not click.
      fireEvent.keyDown(trigger, { key: "Enter" });
      const item = await screen.findByRole(isMulti(variant) ? "menuitemcheckbox" : "menuitemradio", { name });
      fireEvent.click(item);
      // A checkbox item keeps the menu open by design; the single-select dropdown commits on close.
      if (isMulti(variant)) fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    } else {
      fireEvent.click(screen.getByRole(isMulti(variant) ? "checkbox" : "radio", { name }));
    }
    return await waitFor(() => otherBox(variant));
  };

  test("announces its own error in both select types and both display variants", async () => {
    renderSurvey(survey);
    await screen.findAllByText(VARIANTS[0].headline);

    for (const variant of VARIANTS) expectSilentLiveRegion(errorId(variant));

    // Select "Other" everywhere and leave every box empty — the exact state that used to render
    // aria-invalid with no aria-describedby at all.
    const boxes = new Map<string, HTMLElement>();
    for (const variant of VARIANTS) boxes.set(variant.key, await selectOther(variant));

    fireEvent.click(navButton("common.finish"));
    await waitFor(() => expect(byId(errorId(VARIANTS[0]))?.textContent).toBe(REQUIRED_ERROR));

    for (const variant of VARIANTS) {
      // Two nodes describe the region: the group (list) or the trigger (dropdown), AND the box.
      const controls = expectAnnouncedError(errorId(variant), 2);
      const box = otherBox(variant);
      expect(controls, `${variant.key}: the "Other" box itself must be described`).toContain(box);
      expect(box.getAttribute("aria-invalid")).toBe("true");
      // Resolving the IDREF list is the point: a dangling id renders like a correct one but is silent.
      const resolved = resolveDescription(box);
      expect(
        resolved.every((target) => target.exists),
        JSON.stringify(resolved)
      ).toBe(true);
      expect(resolved.map((target) => target.text)).toContain(REQUIRED_ERROR);
      expect(resolved.find((target) => target.id === errorId(variant))?.ariaLive).toBe("polite");
    }

    // Where the failed submit puts focus is left to a browser: happy-dom's selector engine disagrees with
    // browsers on focusFirstControl's query. apps/web/playwright/survey-keyboard-error-announcement.spec.ts checks
    // that it lands on an empty "Other" box rather than the dropdown trigger.

    // Typing clears the announcement and the association on the SAME node, leaving the region mounted.
    for (const variant of VARIANTS) {
      fireEvent.input(otherBox(variant), { target: { value: `Something else for ${variant.key}` } });
    }
    await waitFor(() => {
      for (const variant of VARIANTS) {
        expect(byId(errorId(variant))?.textContent).toBe("");
        expect(describedBy(errorId(variant))).toHaveLength(0);
      }
    });
  });
});

describe("the modal survey", () => {
  test("has no assertive live region anywhere in it", async () => {
    const survey = buildSurvey({
      type: "app",
      elements: [
        { id: "q1", type: "openText", headline: i18n("What went wrong?"), required: true, inputType: "text" },
      ],
    });
    const { container } = renderSurvey(survey, { mode: "modal", overlay: "none" });

    await screen.findByRole("dialog");
    const root = container.querySelector("#fbjs");
    if (!root) throw new Error("the modal survey did not render its #fbjs root");
    // A polite region exists inside the modal, so the zero-count assertion below cannot pass on an
    // empty or wrongly rendered tree.
    expect(root.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(root.querySelectorAll('[aria-live="assertive"]')).toHaveLength(0);
    // The wrapper around the dialog is the one that used to be assertive.
    expect(root.querySelector(":scope > div")?.getAttribute("aria-live")).toBe("polite");
  });
});
