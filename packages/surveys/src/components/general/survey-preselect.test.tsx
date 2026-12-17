import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, test } from "vitest";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * Pre-select answer (ENG-7437) through the real survey tree: what the renderer does with the
 * pre-selections `block-flow` returns. The page opens with them, Back undoes them, the blocks passed
 * over on open add theirs, a URL prefill wins, and a pre-selected required auto-progress question can
 * be accepted. The flow rules themselves are tested in `lib/block-flow.preselect.test.ts`, and the
 * state in `lib/preselection-state.test.ts`.
 */

afterEach(() => {
  cleanup();
});

const REASON = "Why are you here?";
const DETAILS = "Anything to add?";

const textQuestion = (id: string, headline: string) => ({
  id,
  type: "openText",
  headline: i18n(headline),
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
});

const preselectDetails = (value: string) => ({
  id: "preselectaction000000001",
  objective: "preselectAnswer",
  target: "details",
  value: { type: "static", value },
});

const always = { id: "alwaysgroup0000000000001", connector: "and", conditions: [] };

const reasonEquals = (value: string) => ({
  id: "reasongroup0000000000001",
  connector: "and",
  conditions: [
    {
      id: "reasoncond00000000000001",
      leftOperand: { type: "element", value: "reason" },
      operator: "equals",
      rightOperand: { type: "static", value },
    },
  ],
});

const srcIsSet = {
  id: "srcgroup0000000000000001",
  connector: "and",
  conditions: [
    { id: "srccond00000000000000001", leftOperand: { type: "hiddenField", value: "src" }, operator: "isSet" },
  ],
};

/** Reason on the first page, Details on the second; `logic` runs when the first page is left. */
const twoPages = (logic: unknown[], reason: Record<string, unknown> = {}, overrides = {}) => {
  const survey = buildSurvey({
    blocks: [[{ ...textQuestion("reason", REASON), ...reason }], [textQuestion("details", DETAILS)]],
    ...overrides,
  });
  survey.blocks[0].logic = logic as (typeof survey.blocks)[number]["logic"];
  return survey;
};

/** The text field of the question with this headline, on the current card. */
const field = async (headline: string): Promise<HTMLInputElement> => {
  const label = (await screen.findAllByText(headline))[0];
  const input = label.closest("form")?.querySelector<HTMLInputElement>("input, textarea");
  if (!input) throw new Error(`no field for "${headline}"`);
  return input;
};

const type = async (headline: string, value: string) => {
  fireEvent.input(await field(headline), { target: { value } });
};

describe("Pre-select answer in the survey renderer", () => {
  test("Back undoes a pre-selection the respondent hasn't changed, so a rule that no longer matches leaves the page empty", async () => {
    renderSurvey(
      twoPages([
        {
          id: "rule000000000000000001",
          conditions: reasonEquals("match"),
          actions: [preselectDetails("pre")],
        },
      ])
    );

    await type(REASON, "match");
    fireEvent.click(navButton("common.next"));
    await waitFor(async () => expect((await field(DETAILS)).value).toBe("pre"));

    fireEvent.click(navButton("common.back"));
    await type(REASON, "something else");
    fireEvent.click(navButton("common.next"));

    await waitFor(async () => expect((await field(DETAILS)).value).toBe(""));
  });

  test("a block passed over on open adds its pre-selections to the page the survey opens on", async () => {
    // The first page is hidden (`src` is not set), so the survey opens on the second; the first
    // page's rule still runs as it is passed over.
    renderSurvey(
      twoPages(
        [
          {
            id: "rule000000000000000001",
            conditions: always,
            actions: [preselectDetails("from the passed-over page")],
          },
        ],
        { showIf: srcIsSet },
        { hiddenFields: { enabled: true, fieldIds: ["src"] } }
      )
    );

    await waitFor(async () => expect((await field(DETAILS)).value).toBe("from the passed-over page"));
  });

  test("a URL prefill wins over a pre-selection for the same question", async () => {
    const survey = twoPages([]);
    survey.startLogic = [
      {
        id: "startrule000000000000001",
        conditions: always,
        actions: [{ ...preselectDetails("pre"), target: "reason" }],
      },
    ] as typeof survey.startLogic;

    renderSurvey(survey, { prefillResponseData: { reason: "from the URL" } });

    await waitFor(async () => expect((await field(REASON)).value).toBe("from the URL"));
  });

  test("on an auto-progress survey, a pre-selected required single select shows Next, so it can be accepted", async () => {
    const survey = buildSurvey({
      isAutoProgressingEnabled: true,
      blocks: [
        [
          {
            id: "plan",
            type: "multipleChoiceSingle",
            headline: i18n("Which plan?"),
            required: true,
            choices: [
              { id: "alpha", label: i18n("Alpha") },
              { id: "bravo", label: i18n("Bravo") },
            ],
          },
        ],
        [textQuestion("details", DETAILS)],
      ],
    });
    survey.startLogic = [
      {
        id: "startrule000000000000001",
        conditions: always,
        actions: [
          {
            id: "preselectaction000000001",
            objective: "preselectAnswer",
            target: "plan",
            value: { type: "choices", choiceIds: ["bravo"] },
          },
        ],
      },
    ] as typeof survey.startLogic;

    renderSurvey(survey);

    const bravo = await screen.findByRole("radio", { name: "Bravo" });
    await waitFor(() => expect((bravo as HTMLInputElement).checked).toBe(true));
    fireEvent.click(navButton("common.next"));

    await field(DETAILS);
  });
});
