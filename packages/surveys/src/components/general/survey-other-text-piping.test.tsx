import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { type Mock, afterEach, describe, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * Piped "Other" text (ENG-7427) through the real survey tree: C1 asks which brands the respondent
 * knows, with "Other – please specify"; C2's "Other" shows the text typed there as an ordinary
 * option, and picking it stores that text, as typing it would. The answer rules are tested in
 * `lib/block-flow.other-text.test.ts`, the pure helpers in `@formbricks/types`.
 */

// The ranking list animates reordering; a test that ends mid-animation leaves a cancelled animation
// rejecting after cleanup. These tests are about which options show, so the list doesn't animate.
vi.mock("@formkit/auto-animate/react", () => ({ useAutoAnimate: () => [() => undefined] }));

afterEach(() => {
  cleanup();
});

const option = (id: string, label: string) => ({ id, label: i18n(label) });

const brands = {
  id: "c1",
  type: "multipleChoiceMulti",
  headline: i18n("Which brands do you know?"),
  required: false,
  choices: [option("acme", "Acme"), option("globex", "Globex"), option("other", "Other")],
};

const favourite = {
  id: "c2",
  type: "multipleChoiceSingle",
  headline: i18n("Which is your favourite?"),
  required: false,
  optionsCopiedFrom: "c1",
  choices: [option("acme", "Acme"), option("globex", "Globex"), option("other", "Other")],
};

const lastAnswer = (onResponse: Mock<NonNullable<SurveyContainerProps["onResponse"]>>) =>
  onResponse.mock.calls.map(([response]) => response.data).reduce((all, data) => ({ ...all, ...data }), {});

describe("Piped Other text in the survey renderer", () => {
  test("C2 offers the text typed into C1's Other, and picking it stores the text", async () => {
    const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
    renderSurvey(buildSurvey({ elements: [brands, favourite] }), { onResponse });

    fireEvent.click(await screen.findByLabelText("Other"));
    fireEvent.input(await screen.findByPlaceholderText("Please specify"), { target: { value: "XYZ brand" } });
    fireEvent.click(navButton("common.next"));

    const piped = await screen.findByLabelText("XYZ brand");
    expect(screen.queryByLabelText("Other")).toBeNull();
    expect(screen.queryByPlaceholderText("Please specify")).toBeNull();

    fireEvent.click(piped);
    fireEvent.click(navButton("common.finish"));

    await waitFor(() => expect(lastAnswer(onResponse)).toMatchObject({ c2: "XYZ brand" }));
  });

  test("without Other text in C1, C2 shows its ordinary Other with a text box", async () => {
    renderSurvey(buildSurvey({ elements: [brands, favourite] }));

    fireEvent.click(await screen.findByLabelText("Acme"));
    fireEvent.click(navButton("common.next"));

    await waitFor(() => expect(screen.getByText("Which is your favourite?")).toBeTruthy());
    fireEvent.click(await screen.findByLabelText("Other"));
    expect(await screen.findByPlaceholderText("Please specify")).toBeTruthy();
  });

  test("on the same page, a shuffled ranking shows the piped option as soon as C1's text is typed", async () => {
    const ranking = {
      ...favourite,
      type: "ranking",
      shuffleOption: "all",
      headline: i18n("Rank them"),
    };
    renderSurvey(buildSurvey({ blocks: [[brands, ranking]] }));

    fireEvent.click(await screen.findByLabelText("Other"));
    fireEvent.input(await screen.findByPlaceholderText("Please specify"), { target: { value: "XYZ brand" } });

    expect(await screen.findByText("XYZ brand")).toBeTruthy();
  });

  test("when C1's text names one of C2's options, C2 offers that option once and no piped copy", async () => {
    const withInitech = { ...favourite, choices: [option("initech", "Initech"), ...favourite.choices] };
    renderSurvey(buildSurvey({ elements: [brands, withInitech] }));

    fireEvent.click(await screen.findByLabelText("Other"));
    fireEvent.input(await screen.findByPlaceholderText("Please specify"), { target: { value: "Initech" } });
    fireEvent.click(navButton("common.next"));

    await waitFor(() => expect(screen.getByText("Which is your favourite?")).toBeTruthy());
    expect(screen.getAllByLabelText("Initech")).toHaveLength(1);
    expect(screen.getByLabelText("Other")).toBeTruthy();
  });

  test("when C1's text names a hidden option of C2, C2 doesn't offer it as piped text", async () => {
    const hiddenInitech = { id: "initech", label: i18n("Initech"), hidden: true };
    const withHidden = { ...favourite, choices: [hiddenInitech, ...favourite.choices] };
    renderSurvey(buildSurvey({ elements: [brands, withHidden] }));

    fireEvent.click(await screen.findByLabelText("Other"));
    fireEvent.input(await screen.findByPlaceholderText("Please specify"), { target: { value: "Initech" } });
    fireEvent.click(navButton("common.next"));

    await waitFor(() => expect(screen.getByText("Which is your favourite?")).toBeTruthy());
    expect(screen.queryByLabelText("Initech")).toBeNull();
    expect(screen.getByLabelText("Other")).toBeTruthy();
  });

  test("after going back and editing C1, a question on C2's page that recalls C2 shows the new text", async () => {
    const why = {
      id: "why",
      type: "openText",
      headline: i18n("Why #recall:c2/fallback:that#?"),
      required: false,
      inputType: "text",
      charLimit: { enabled: false },
    };
    renderSurvey(buildSurvey({ blocks: [[brands], [favourite, why]] }));

    fireEvent.click(await screen.findByLabelText("Other"));
    fireEvent.input(await screen.findByPlaceholderText("Please specify"), { target: { value: "Old" } });
    fireEvent.click(navButton("common.next"));
    fireEvent.click(await screen.findByLabelText("Old"));
    await screen.findByText("Why Old?");

    fireEvent.click(navButton("common.back"));
    fireEvent.input(await screen.findByDisplayValue("Old"), { target: { value: "New" } });
    fireEvent.click(navButton("common.next"));

    expect((await screen.findByLabelText<HTMLInputElement>("New")).checked).toBe(true);
    expect(await screen.findByText("Why New?")).toBeTruthy();
    expect(screen.queryByText("Why Old?")).toBeNull();
  });
});
