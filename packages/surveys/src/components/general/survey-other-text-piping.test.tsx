import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

/**
 * Piped "Other" text (ENG-7427) through the real survey tree: C1 asks which brands the respondent
 * knows, with "Other – please specify"; C2's "Other" shows the text typed there as an ordinary
 * option, and picking it stores that text, as typing it would. The answer rules are tested in
 * `lib/block-flow.other-text.test.ts`, the pure helpers in `@formbricks/types`.
 */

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
  otherTextFrom: "c1",
  choices: [option("acme", "Acme"), option("globex", "Globex"), option("other", "Other")],
};

const lastAnswer = (onResponse: ReturnType<typeof vi.fn>) =>
  onResponse.mock.calls.map(([response]) => response.data).reduce((all, data) => ({ ...all, ...data }), {});

describe("Piped Other text in the survey renderer", () => {
  test("C2 offers the text typed into C1's Other, and picking it stores the text", async () => {
    const onResponse = vi.fn();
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
});
