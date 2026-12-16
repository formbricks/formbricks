import { describe, expect, test, vi } from "vitest";
import type { TCodeIssue } from "@formbricks/types/surveys/codes";
import type { TDraftChoice, TSurveyImportDraftElement } from "./draft";
import { applyImportCodes } from "./import-codes";

// The code checks always refuse the first question's default code: a refusal the gate cannot pin on
// any code of the file's, which only the safety net answers.

vi.mock("@formbricks/types/surveys/codes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@formbricks/types/surveys/codes")>();
  return {
    ...actual,
    validateSurveyCodes: (input: Parameters<typeof actual.validateSurveyCodes>[0]): TCodeIssue[] => {
      return [
        ...actual.validateSurveyCodes(input),
        {
          kind: "clashes_export_column",
          path: ["blocks", 0, "elements", 0, "code"],
          value: "q1",
          message: "Refused for the test.",
        },
      ];
    },
  };
});

const { validateSurveyCodes } = await vi.importActual<typeof import("@formbricks/types/surveys/codes")>(
  "@formbricks/types/surveys/codes"
);

const element = (id: string, choiceIds: string[] = []): TSurveyImportDraftElement => ({
  id,
  headline: { "en-US": id },
  required: false,
  isDraft: true,
  type: "multipleChoiceMulti",
  choices: choiceIds.map((choiceId): TDraftChoice => ({ id: choiceId, label: { "en-US": choiceId } })),
  shuffleOption: "none",
  displayType: "list",
});

describe("applyImportCodes: the safety net", () => {
  test("a draft the checks still refuse after the gate keeps none of the file's codes, each reported", () => {
    const { blocks, issues } = applyImportCodes(
      [{ id: "b1", name: "Block 1", elements: [element("e1"), element("e2", ["c1", "c2"])] }],
      {
        embeddedDataNames: [],
        sources: new Map([
          ["e1", { questionRef: "R1", questionTag: "R1", label: null, answerCodes: new Map() }],
          [
            "e2",
            { questionRef: "R2", questionTag: "Age", label: "Age", answerCodes: new Map([["c1", "7"]]) },
          ],
        ]),
      }
    );

    const coded = blocks[0].elements as (TSurveyImportDraftElement & { choices: TDraftChoice[] })[];
    expect(coded.map((draft) => draft.code)).toEqual(["q1", "q2"]);
    expect(coded[1].choices.map((option) => option.code)).toEqual(["1", "2"]);
    expect(validateSurveyCodes({ blocks })).toEqual([]);
    expect(issues).toEqual([
      expect.objectContaining({
        questionRef: "R2",
        params: { label: "Age", code: "q2", cause: "reset", values: "7", codes: "1" },
      }),
    ]);
  });
});
