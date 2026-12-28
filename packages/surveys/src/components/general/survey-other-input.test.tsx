import { cleanup, fireEvent, waitFor } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { SurveyContainerProps } from "@formbricks/types/formbricks-surveys";
import { buildSurvey, i18n, navButton, renderSurvey, screen } from "./__fixtures__/rendered-survey";

afterEach(cleanup);

test.each([
  { type: "multipleChoiceSingle", expected: "XYZ brand" },
  { type: "multipleChoiceMulti", expected: ["Brand A", "XYZ brand"] },
])("$type keeps every character typed into Other without a pause", async ({ type, expected }) => {
  const user = userEvent.setup({ delay: null });
  const onResponse = vi.fn<NonNullable<SurveyContainerProps["onResponse"]>>();
  const question = {
    id: "brands",
    type,
    headline: i18n("Which brands do you know?"),
    required: true,
    choices: [
      { id: "a", label: i18n("Brand A") },
      { id: "other", label: i18n("Other") },
    ],
  };
  renderSurvey(buildSurvey({ elements: [question] }), { onResponse });

  if (type === "multipleChoiceMulti") fireEvent.click(await screen.findByLabelText("Brand A"));
  fireEvent.click(await screen.findByLabelText("Other"));
  const input = await screen.findByRole<HTMLInputElement>("textbox");
  await user.type(input, "XYZ brand");

  expect(input.value).toBe("XYZ brand");
  fireEvent.click(navButton("common.finish"));
  await waitFor(() =>
    expect(onResponse).toHaveBeenCalledWith(expect.objectContaining({ data: { brands: expected } }))
  );
});
