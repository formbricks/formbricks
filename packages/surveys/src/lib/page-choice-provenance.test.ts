import { expect, test } from "vitest";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { ZSurveyMultipleChoiceMultiElement } from "@formbricks/types/surveys/elements";
import type { TPageVisibility } from "./block-flow";
import { getPageChoiceIds } from "./response-provenance";

const blocks: TSurveyBlock[] = [
  {
    id: "b",
    name: "Choices",
    elements: [
      ZSurveyMultipleChoiceMultiElement.parse({
        id: "colors",
        type: "multipleChoiceMulti",
        required: false,
        headline: { default: "Colors" },
        choices: [
          { id: "red", label: { default: "Red" } },
          { id: "blue", label: { default: "Blue" } },
          { id: "other", label: { default: "Other" } },
        ],
      }),
    ],
  },
];
const page: TPageVisibility = {
  shown: true,
  visibleElementIds: ["colors"],
  hiddenElementIds: [],
  optionsNotShown: { colors: { choices: ["red"] } },
  data: { colors: ["Blue", "Blue"] },
};

test("hidden first selections remove their identity slot without shifting regular and Other identities", () => {
  expect(
    getPageChoiceIds({ colors: ["Red", "Blue", "Blue"] }, page, blocks, "default", {
      colors: ["red", "other", "blue"],
    })
  ).toEqual({ colors: ["other", "blue"] });
});

test("projection retains unknown slots and discards incompatible or wholly hidden answers", () => {
  expect(
    getPageChoiceIds({ colors: ["Red", "Blue", "Blue"] }, page, blocks, "default", {
      colors: ["red", null, "blue"],
    })
  ).toEqual({ colors: [null, "blue"] });
  expect(
    getPageChoiceIds({ colors: ["Red", "Blue"] }, page, blocks, "default", { colors: ["red", "blue"] })
  ).toEqual({});
  expect(
    getPageChoiceIds(
      { colors: ["Red", "Blue", "Blue"] },
      { ...page, hiddenElementIds: ["colors"] },
      blocks,
      "default",
      { colors: ["red", "other", "blue"] }
    )
  ).toEqual({});
});
