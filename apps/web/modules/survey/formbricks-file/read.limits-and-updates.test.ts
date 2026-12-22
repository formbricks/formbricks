import { ACTION_CLASS_ID, file, references, refusalOf, survey } from "./__mocks__/read-setup";
import { describe, expect, test } from "vitest";
import { V3_SURVEY_MAX_LANGUAGES } from "@/app/api/v3/surveys/schemas";
import { SurveyImportFileTooLargeError } from "@/modules/survey/import/core/errors";
import {
  FORMBRICKS_FILE_MAX_ACTION_CLASSES,
  FORMBRICKS_FILE_MAX_ATTRIBUTE_KEYS,
  FORMBRICKS_FILE_MAX_EMBEDDED_FIELDS,
  FORMBRICKS_FILE_MAX_OPTIONS_PER_QUESTION,
  FORMBRICKS_FILE_MAX_SURVEY_BYTES,
  FORMBRICKS_FILE_MAX_TEXT_CHARS,
} from "./limits";
import {
  readFormbricksFile,
  readFormbricksFileContent,
  readFormbricksFileUpdateContent,
  upgradeFormbricksFile,
} from "./read";

describe("readFormbricksFile's limits", () => {
  const actionClass = (index: number) => ({
    id: `claction${String(index).padStart(16, "0")}`,
    name: `Action ${index}`,
    description: null,
    type: "code",
    key: `action-${index}`,
    noCodeConfig: null,
  });
  const attributeKey = (index: number) => ({
    key: `key_${index}`,
    name: `Key ${index}`,
    description: null,
    dataType: "string",
  });
  const embeddedField = (index: number) => ({
    storageKey: `field_${index}`,
    key: `field_${index}`,
    name: `Field ${index}`,
    source: "ingested",
    dataType: "string",
    defaultValue: null,
    locked: false,
  });
  const language = (index: number) => ({ code: `x-${index}`, alias: `Language ${index}` });

  test.each([
    ["actionClasses", FORMBRICKS_FILE_MAX_ACTION_CLASSES, actionClass],
    ["attributeKeys", FORMBRICKS_FILE_MAX_ATTRIBUTE_KEYS, attributeKey],
    ["embeddedFields", FORMBRICKS_FILE_MAX_EMBEDDED_FIELDS, embeddedField],
    ["languages", V3_SURVEY_MAX_LANGUAGES, language],
  ] as const)("reads %s up to %i, and refuses one more naming the list", (kind, max, build) => {
    const listOf = (count: number) => ({
      ...references(),
      [kind]: Array.from({ length: count }, (_, index) => build(index)),
    });

    expect(readFormbricksFile(file({ references: listOf(max) })).content.references[kind]).toHaveLength(max);

    const refusal = refusalOf(() => readFormbricksFile(file({ references: listOf(max + 1) })));
    expect(refusal.problemCode).toBe("formbricks_file_invalid");
    expect(refusal.invalidParams).toEqual([expect.objectContaining({ name: `file.references.${kind}` })]);
  });

  /**
   * A survey whose JSON is exactly `bytes` long, padded in the labels of a question's choices, none past
   * the text cap.
   */
  const surveyOfSize = (bytes: number) => {
    const choiceCount = 30;
    const padded = (padding: number) => {
      const labels = Array.from({ length: choiceCount * 2 }, (_, index) => {
        const extra = Math.min(
          Math.max(padding - index * (FORMBRICKS_FILE_MAX_TEXT_CHARS - 1), 0),
          FORMBRICKS_FILE_MAX_TEXT_CHARS - 1
        );
        return `C${"x".repeat(extra)}`;
      });
      const base = survey();
      return {
        ...base,
        blocks: [
          {
            ...base.blocks[0],
            elements: [
              ...base.blocks[0].elements,
              {
                id: "padded",
                type: "multipleChoiceSingle",
                headline: { "en-US": "Which one?", "de-DE": "Welche?" },
                required: true,
                choices: Array.from({ length: choiceCount }, (_, index) => ({
                  id: `choice_${index}`,
                  label: { "en-US": labels[index * 2], "de-DE": labels[index * 2 + 1] },
                })),
              },
            ],
          },
        ],
      };
    };
    return padded(bytes - JSON.stringify(padded(0)).length);
  };

  test("reads a survey of exactly the size one may weigh, and refuses a byte more with a 413 naming the survey", () => {
    const atLimit = surveyOfSize(FORMBRICKS_FILE_MAX_SURVEY_BYTES);
    expect(Buffer.byteLength(JSON.stringify(atLimit))).toBe(FORMBRICKS_FILE_MAX_SURVEY_BYTES);
    expect(readFormbricksFile(file({ survey: atLimit })).content.survey).toEqual(atLimit);

    const overLimit = file({ survey: surveyOfSize(FORMBRICKS_FILE_MAX_SURVEY_BYTES + 1) });
    expect(() => readFormbricksFile(overLimit)).toThrow(SurveyImportFileTooLargeError);
    expect(() => readFormbricksFile(overLimit)).toThrow(
      expect.objectContaining({
        invalidParams: [
          expect.objectContaining({
            name: "file.survey",
            code: "file_limit_exceeded",
            identifier: "survey_size",
          }),
        ],
      })
    );
  });

  const option = (index: number) => ({
    id: `option_${index}`,
    label: { "en-US": `Option ${index}`, "de-DE": `Option ${index}` },
  });
  const options = (count: number) => Array.from({ length: count }, (_, index) => option(index));
  const surveyWith = (element: Record<string, unknown>) => {
    const base = survey();
    return { ...base, blocks: [{ ...base.blocks[0], elements: [element] }] };
  };
  const headline = { "en-US": "Which one?", "de-DE": "Welche?" };

  test.each([
    [
      "choices",
      (count: number) => ({
        id: "pick",
        type: "multipleChoiceSingle",
        headline,
        required: true,
        choices: options(count),
      }),
    ],
    [
      "rows",
      (count: number) => ({
        id: "grid",
        type: "matrix",
        headline,
        required: true,
        rows: options(count),
        columns: options(2),
      }),
    ],
    [
      "columns",
      (count: number) => ({
        id: "grid",
        type: "matrix",
        headline,
        required: true,
        rows: options(2),
        columns: options(count),
      }),
    ],
  ] as const)(
    "reads a question's %s up to the option cap, and refuses one more naming the list",
    (key, build) => {
      const atLimit = file({ survey: surveyWith(build(FORMBRICKS_FILE_MAX_OPTIONS_PER_QUESTION)) });
      expect(readFormbricksFile(atLimit).content.survey).toEqual(atLimit.survey);

      const refusal = refusalOf(() =>
        readFormbricksFile(file({ survey: surveyWith(build(FORMBRICKS_FILE_MAX_OPTIONS_PER_QUESTION + 1)) }))
      );
      expect(refusal.problemCode).toBe("formbricks_file_invalid");
      expect(refusal.invalidParams).toEqual([
        expect.objectContaining({ name: `file.survey.blocks.0.elements.0.${key}`, code: "limit_exceeded" }),
      ]);
    }
  );

  test("reads a text up to the text cap in any language, and refuses one character more naming the text", () => {
    const withGermanHeadline = (text: string) =>
      surveyWith({ ...survey().blocks[0].elements[0], headline: { "en-US": "How likely?", "de-DE": text } });

    const atLimit = file({ survey: withGermanHeadline("x".repeat(FORMBRICKS_FILE_MAX_TEXT_CHARS)) });
    expect(readFormbricksFile(atLimit).content.survey).toEqual(atLimit.survey);

    const refusal = refusalOf(() =>
      readFormbricksFile(file({ survey: withGermanHeadline("x".repeat(FORMBRICKS_FILE_MAX_TEXT_CHARS + 1)) }))
    );
    expect(refusal.problemCode).toBe("formbricks_file_invalid");
    expect(refusal.invalidParams).toEqual([
      expect.objectContaining({
        name: "file.survey.blocks.0.elements.0.headline.de-DE",
        code: "limit_exceeded",
      }),
    ]);
  });

  test("holds the reviewed content sent back to the same content caps, named from the request body", () => {
    const refusal = refusalOf(() =>
      readFormbricksFileContent({
        survey: surveyWith({
          id: "pick",
          type: "multipleChoiceSingle",
          headline,
          required: true,
          choices: options(FORMBRICKS_FILE_MAX_OPTIONS_PER_QUESTION + 1),
        }),
        references: references(),
      })
    );
    expect(refusal.invalidParams).toEqual([
      expect.objectContaining({ name: "survey.blocks.0.elements.0.choices", code: "limit_exceeded" }),
    ]);
  });
});

describe("readFormbricksFileContent", () => {
  test("reads the survey and references the dialog sends back, naming problems from the body's root", () => {
    expect(readFormbricksFileContent({ survey: survey(), references: references() }).content.survey).toEqual(
      survey()
    );

    const refusal = refusalOf(() =>
      readFormbricksFileContent({ survey: { ...survey(), name: 42 }, references: references() })
    );
    expect(refusal.invalidParams).toEqual([expect.objectContaining({ name: "survey.name" })]);
  });
});

describe("readFormbricksFileUpdateContent (ENG-7264)", () => {
  const withoutIds = () => {
    const { id: _blockId, ...block } = survey().blocks[0];
    const { id: _elementId, ...element } = block.elements[0];
    return { ...survey(), blocks: [{ ...block, elements: [element] }] };
  };

  test("a file imported as a new survey may leave its ids out", () => {
    expect(() => readFormbricksFileContent({ survey: withoutIds(), references: references() })).not.toThrow();
  });

  test("a file that replaces a stored survey must keep its block and question ids", () => {
    const refusal = refusalOf(() =>
      readFormbricksFileUpdateContent({ survey: withoutIds(), references: references() })
    );
    // Only the element id is refused at read. A block id stays optional in the file shape; the patch the
    // update becomes refuses a missing one (`schemas.test.ts`).
    expect(refusal.invalidParams.map((param) => param.name)).toContain("survey.blocks.0.elements.0.id");
  });
});

describe("upgradeFormbricksFile", () => {
  test("runs each step from the file's format up to the current one, in order", () => {
    const upgraded = upgradeFormbricksFile(
      { formbricks: { format: 1 }, trail: [] },
      {
        from: 1,
        to: 3,
        steps: {
          1: (old) => ({ ...old, trail: [...(old.trail as string[]), "1→2"] }),
          2: (old) => ({ ...old, trail: [...(old.trail as string[]), "2→3"] }),
        },
      }
    );

    expect(upgraded.trail).toEqual(["1→2", "2→3"]);
  });

  test("leaves a file of the current format as it is", () => {
    const current = file();
    expect(upgradeFormbricksFile(current, { from: 1 })).toBe(current);
  });

  test("throws when a format has no step to the next", () => {
    expect(() => upgradeFormbricksFile({}, { from: 1, to: 2, steps: {} })).toThrow(
      "No upgrade step from Formbricks file format 1"
    );
  });
});

describe("readFormbricksFile: an action class says what identifies it", () => {
  const withActionClass = (actionClass: Record<string, unknown>) =>
    file({
      references: {
        ...references(),
        actionClasses: [{ id: ACTION_CLASS_ID, name: "Checkout", description: null, ...actionClass }],
      },
    });

  test.each([
    ["a code action without a key", { type: "code", key: null, noCodeConfig: null }, "key"],
    ["a code action with an empty key", { type: "code", key: "  ", noCodeConfig: null }, "key"],
    [
      "a no-code action without a configuration",
      { type: "noCode", key: null, noCodeConfig: null },
      "noCodeConfig",
    ],
  ])("refuses %s, which an import could not tell from another", (_what, actionClass, field) => {
    const refusal = refusalOf(() => readFormbricksFile(withActionClass(actionClass)));

    expect(refusal.invalidParams).toEqual([
      expect.objectContaining({ name: `file.references.actionClasses.0.${field}` }),
    ]);
  });
});
