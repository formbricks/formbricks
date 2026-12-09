import { describe, expect, test, vi } from "vitest";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TResponseData } from "@formbricks/types/responses";
import { advanceFromBlock, getPageAnswers, getPageVisibility } from "./block-flow";

vi.mock("@/lib/i18n", () => ({
  getLocalizedValue: vi.fn((value, language) =>
    typeof value === "object" ? value[language] || value["default"] || "" : value
  ),
}));

/**
 * Piped "Other" text (ENG-7427) in the page flow: the respondent picked the piped option on C2, went
 * back and changed the text in C1. C2's answer follows the new text, on screen and on submit, also
 * when the respondent doesn't touch C2 again.
 *
 * b1 asks C1 (multi select with Other). b2 asks C2 (of the type under test), which pipes C1's Other.
 */

const option = (id: string, label: string) => ({ id, label: { default: label } });

const makeSurvey = (targetType: string) =>
  ({
    id: "survey1",
    name: "Survey",
    blocks: [
      {
        id: "b1",
        name: "b1",
        elements: [
          {
            id: "c1",
            type: "multipleChoiceMulti",
            headline: { default: "Brands" },
            required: false,
            choices: [option("acme", "Acme"), option("other", "Other")],
          },
        ],
      },
      {
        id: "b2",
        name: "b2",
        elements: [
          {
            id: "c2",
            type: targetType,
            headline: { default: "Favourite" },
            required: false,
            optionsCopiedFrom: "c1",
            choices: [option("acme", "Acme"), option("other", "Other")],
          },
        ],
      },
    ],
    endings: [],
    variables: [],
    hiddenFields: { enabled: false },
    languages: [],
  }) as unknown as TJsWorkspaceStateSurvey;

const pageInput = (survey: TJsWorkspaceStateSurvey, responseData: TResponseData) => ({
  survey,
  blockId: "b2",
  responseData,
  variables: {},
  selectedLanguage: "default",
  reservedFieldValues: {},
});

describe("piped Other text in the page flow", () => {
  test.each([
    ["multipleChoiceSingle", "XYZ", "XYZ brand"],
    ["multipleChoiceMulti", ["Acme", "XYZ"], ["Acme", "XYZ brand"]],
    ["ranking", ["XYZ", "Acme"], ["XYZ brand", "Acme"]],
  ])("a %s answer follows the text changed in the source", (type, stored, expected) => {
    const survey = makeSurvey(type);
    const responseData: TResponseData = { c1: ["Acme", "", "XYZ brand"], c2: stored };

    const page = getPageVisibility(pageInput(survey, responseData));
    expect(getPageAnswers(responseData, page).c2).toEqual(expected);

    // Submitted without touching C2: the answer still goes out with the new text.
    const advanced = advanceFromBlock({ ...pageInput(survey, responseData), submittedData: {} });
    expect(advanced.submittedData).toEqual({ c2: expected });
  });

  test("an answer that names an authored option, or a source without Other text, is left alone", () => {
    const survey = makeSurvey("multipleChoiceSingle");
    const picked: TResponseData = { c1: ["Acme", "", "XYZ brand"], c2: "Acme" };
    expect(getPageAnswers(picked, getPageVisibility(pageInput(survey, picked)))).toBe(picked);

    const noText: TResponseData = { c1: ["Acme"], c2: "typed here" };
    expect(getPageAnswers(noText, getPageVisibility(pageInput(survey, noText)))).toBe(noText);
    expect(advanceFromBlock({ ...pageInput(survey, noText), submittedData: {} }).submittedData).toEqual({});
  });
});
