import { describe, expect, test, vi } from "vitest";
import { V3_SURVEY_MAX_LANGUAGES } from "@/app/api/v3/surveys/schemas";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import { SurveyImportFileTooLargeError } from "@/modules/survey/import/core/errors";
import { FORMBRICKS_FILE_V1_SCHEMA_URL } from "./envelope";
import {
  FORMBRICKS_FILE_MAX_ACTION_CLASSES,
  FORMBRICKS_FILE_MAX_APP_VERSION_CHARS,
  FORMBRICKS_FILE_MAX_ATTRIBUTE_KEYS,
  FORMBRICKS_FILE_MAX_DEFAULT_VALUE_CHARS,
  FORMBRICKS_FILE_MAX_DESCRIPTION_CHARS,
  FORMBRICKS_FILE_MAX_EMBEDDED_FIELDS,
  FORMBRICKS_FILE_MAX_KEY_CHARS,
  FORMBRICKS_FILE_MAX_LANGUAGE_CODE_CHARS,
  FORMBRICKS_FILE_MAX_NAME_CHARS,
  FORMBRICKS_FILE_MAX_NO_CODE_CONFIG_CHARS,
  FORMBRICKS_FILE_MAX_OPTIONS_PER_QUESTION,
  FORMBRICKS_FILE_MAX_REPORTED_DROPPED_KEYS,
  FORMBRICKS_FILE_MAX_SCHEMA_URL_CHARS,
  FORMBRICKS_FILE_MAX_SURVEY_BYTES,
  FORMBRICKS_FILE_MAX_TEXT_CHARS,
} from "./limits";
import {
  readFormbricksFile,
  readFormbricksFileContent,
  readFormbricksFileUpdateContent,
  upgradeFormbricksFile,
} from "./read";

vi.mock("server-only", () => ({}));

const ACTION_CLASS_ID = "claction0000000000000001";

const survey = () => ({
  name: "Onboarding NPS",
  type: "link",
  defaultLanguage: "en-US",
  languages: [
    { code: "en-US", default: true, enabled: true },
    { code: "de-DE", default: false, enabled: true },
  ],
  blocks: [
    {
      id: "clblock00000000000000001",
      name: "Block 1",
      elements: [
        {
          id: "nps",
          type: "nps",
          headline: { "en-US": "How likely?", "de-DE": "Wie wahrscheinlich?" },
          required: true,
        },
      ],
    },
  ],
});

const references = () => ({ actionClasses: [], attributeKeys: [], embeddedFields: [] });

const file = (overrides: Record<string, unknown> = {}) => ({
  $schema: FORMBRICKS_FILE_V1_SCHEMA_URL,
  formbricks: {
    format: 1,
    exportedAt: "2026-10-30T12:00:00.000Z",
    appVersion: "6.2.0",
    source: {
      surveyId: "clsurvey0000000000000001",
      workspaceId: "clworkspace0000000000001",
      updatedAt: "2026-10-29T11:30:00.000Z",
    },
  },
  survey: survey(),
  references: references(),
  ...overrides,
});

/** The refusal a read throws, for its problem code and params. */
const refusalOf = (read: () => unknown): SurveyImportInputError => {
  try {
    read();
  } catch (error) {
    if (error instanceof SurveyImportInputError) return error;
    throw error;
  }
  throw new Error("Expected the read to refuse the file");
};

describe("a question a Formbricks file gets wrong", () => {
  const withElements = (elements: unknown[]) => {
    const base = survey();
    return file({ survey: { ...base, blocks: [{ ...base.blocks[0], elements }] } });
  };
  const openText = (id: string) => ({
    id,
    type: "openText",
    headline: { "en-US": "Q", "de-DE": "F" },
    required: true,
    inputType: "text",
  });

  test("a question ID used twice in one block: duplicate_identifier, at the second question's id", () => {
    expect(
      refusalOf(() => readFormbricksFile(withElements([openText("q1"), openText("q1")]))).invalidParams
    ).toEqual([
      expect.objectContaining({ name: "file.survey.blocks.0.elements.1.id", code: "duplicate_identifier" }),
    ]);
  });

  test("a question without a headline: missing_required_field", () => {
    const { headline: _headline, ...withoutHeadline } = openText("q1");
    expect(refusalOf(() => readFormbricksFile(withElements([withoutHeadline]))).invalidParams).toContainEqual(
      expect.objectContaining({
        name: "file.survey.blocks.0.elements.0.headline",
        code: "missing_required_field",
      })
    );
  });
});

describe("each string a Formbricks file's envelope and references carry", () => {
  /** A text of `length` characters. */
  const text = (length: number) => "x".repeat(length);
  /** A no-code configuration whose JSON is exactly `chars` characters. */
  const noCodeConfigOf = (chars: number) => {
    const empty = { type: "pageView", urlFilters: [{ rule: "contains", value: "" }] };
    const padding = chars - JSON.stringify(empty).length;
    return { type: "pageView", urlFilters: [{ rule: "contains", value: `/${text(padding - 1)}` }] };
  };
  const actionClass = (overrides: Record<string, unknown> = {}) => ({
    id: ACTION_CLASS_ID,
    name: "Checkout",
    description: null,
    type: "code",
    key: "checkout",
    noCodeConfig: null,
    ...overrides,
  });
  const attributeKey = (overrides: Record<string, unknown> = {}) => ({
    key: "plan",
    name: "Plan",
    description: null,
    dataType: "string",
    ...overrides,
  });
  const embeddedField = (overrides: Record<string, unknown> = {}) => ({
    storageKey: "plan_tier",
    key: "plan_tier",
    name: "Plan tier",
    source: "ingested",
    dataType: "string",
    defaultValue: null,
    locked: false,
    ...overrides,
  });
  const withReferences = (overrides: Record<string, unknown>) =>
    file({ references: { ...references(), ...overrides } });
  const withMeta = (overrides: Record<string, unknown>) =>
    file({ formbricks: { ...file().formbricks, ...overrides } });

  test.each(["name", "key"])("an action class whose %s is only spaces is refused as empty", (field) => {
    const refusal = refusalOf(() =>
      readFormbricksFile(withReferences({ actionClasses: [actionClass({ [field]: "   " })] }))
    );
    expect(refusal.invalidParams).toContainEqual(
      expect.objectContaining({ name: `file.references.actionClasses.0.${field}` })
    );
  });

  test.each([
    [
      "an attribute key's name",
      () => withReferences({ attributeKeys: [attributeKey({ name: "  " })] }),
      "attributeKeys.0.name",
    ],
    [
      "a shared field's name",
      () => withReferences({ embeddedFields: [embeddedField({ name: "  " })] }),
      "embeddedFields.0.name",
    ],
    [
      "a language's alias",
      () => withReferences({ languages: [{ code: "de-DE", alias: "  " }] }),
      "languages.0.alias",
    ],
  ])("%s of spaces alone is refused as empty", (_what, build, field) => {
    expect(refusalOf(() => readFormbricksFile(build())).invalidParams).toContainEqual(
      expect.objectContaining({ name: `file.references.${field}` })
    );
  });

  test("an action class's name and key are kept trimmed", () => {
    const read = readFormbricksFile(
      withReferences({ actionClasses: [actionClass({ name: "  Checkout  ", key: " checkout " })] })
    );
    expect(read.content.references.actionClasses[0]).toMatchObject({ name: "Checkout", key: "checkout" });
  });

  // Each case: the field the refusal names, its cap, and the file with that field at a given length.
  const cases: [string, number, (length: number) => Record<string, unknown>][] = [
    ["file.$schema", FORMBRICKS_FILE_MAX_SCHEMA_URL_CHARS, (length) => file({ $schema: text(length) })],
    [
      "file.formbricks.appVersion",
      FORMBRICKS_FILE_MAX_APP_VERSION_CHARS,
      (length) => withMeta({ appVersion: text(length) }),
    ],
    [
      "file.references.actionClasses.0.name",
      FORMBRICKS_FILE_MAX_NAME_CHARS,
      (length) => withReferences({ actionClasses: [actionClass({ name: text(length) })] }),
    ],
    [
      "file.references.actionClasses.0.description",
      FORMBRICKS_FILE_MAX_DESCRIPTION_CHARS,
      (length) => withReferences({ actionClasses: [actionClass({ description: text(length) })] }),
    ],
    [
      "file.references.actionClasses.0.key",
      FORMBRICKS_FILE_MAX_KEY_CHARS,
      (length) => withReferences({ actionClasses: [actionClass({ key: text(length) })] }),
    ],
    [
      "file.references.actionClasses.0.noCodeConfig",
      FORMBRICKS_FILE_MAX_NO_CODE_CONFIG_CHARS,
      (length) =>
        withReferences({
          actionClasses: [actionClass({ type: "noCode", key: null, noCodeConfig: noCodeConfigOf(length) })],
        }),
    ],
    [
      "file.references.attributeKeys.0.key",
      FORMBRICKS_FILE_MAX_KEY_CHARS,
      (length) => withReferences({ attributeKeys: [attributeKey({ key: text(length) })] }),
    ],
    [
      "file.references.attributeKeys.0.name",
      FORMBRICKS_FILE_MAX_NAME_CHARS,
      (length) => withReferences({ attributeKeys: [attributeKey({ name: text(length) })] }),
    ],
    [
      "file.references.attributeKeys.0.description",
      FORMBRICKS_FILE_MAX_DESCRIPTION_CHARS,
      (length) => withReferences({ attributeKeys: [attributeKey({ description: text(length) })] }),
    ],
    [
      "file.references.embeddedFields.0.storageKey",
      FORMBRICKS_FILE_MAX_KEY_CHARS,
      (length) => withReferences({ embeddedFields: [embeddedField({ storageKey: text(length) })] }),
    ],
    [
      "file.references.embeddedFields.0.key",
      FORMBRICKS_FILE_MAX_KEY_CHARS,
      (length) => withReferences({ embeddedFields: [embeddedField({ key: text(length) })] }),
    ],
    [
      "file.references.embeddedFields.0.name",
      FORMBRICKS_FILE_MAX_NAME_CHARS,
      (length) => withReferences({ embeddedFields: [embeddedField({ name: text(length) })] }),
    ],
    [
      "file.references.embeddedFields.0.defaultValue",
      FORMBRICKS_FILE_MAX_DEFAULT_VALUE_CHARS,
      (length) => withReferences({ embeddedFields: [embeddedField({ defaultValue: text(length) })] }),
    ],
    [
      "file.references.languages.0.code",
      FORMBRICKS_FILE_MAX_LANGUAGE_CODE_CHARS,
      (length) => withReferences({ languages: [{ code: text(length), alias: "German" }] }),
    ],
    [
      "file.references.languages.0.alias",
      FORMBRICKS_FILE_MAX_NAME_CHARS,
      (length) => withReferences({ languages: [{ code: "de-DE", alias: text(length) }] }),
    ],
  ];

  test.each(cases)(
    "%s is read at its cap, and refused one past it with a 422 naming it",
    (name, cap, fileWith) => {
      expect(() => readFormbricksFile(fileWith(cap))).not.toThrow();

      const refusal = refusalOf(() => readFormbricksFile(fileWith(cap + 1)));

      expect(refusal.problemCode).toBe("formbricks_file_invalid");
      expect(refusal.invalidParams).toEqual([expect.objectContaining({ name })]);
    }
  );

  test("the reviewed content sent back is held to the same caps, named from the request body", () => {
    const body = {
      survey: survey(),
      references: {
        ...references(),
        attributeKeys: [attributeKey({ key: text(FORMBRICKS_FILE_MAX_KEY_CHARS + 1) })],
      },
    };

    const refusal = refusalOf(() => readFormbricksFileContent(body));

    expect(refusal.invalidParams).toEqual([
      expect.objectContaining({ name: "references.attributeKeys.0.key" }),
    ]);
  });
});

describe("readFormbricksFile", () => {
  test("reads a format 1 file: the survey as its create body, its references, no report lines", () => {
    const read = readFormbricksFile(file());

    expect(read.content.survey).toEqual(survey());
    expect(read.content.references).toEqual(references());
    expect(read.issues).toEqual([]);
  });

  test("refuses a file from a newer Formbricks, naming the format it has", () => {
    const refusal = refusalOf(() =>
      readFormbricksFile(file({ formbricks: { ...file().formbricks, format: 2 } }))
    );

    expect(refusal.problemCode).toBe("formbricks_file_too_new");
    expect(refusal.invalidParams).toEqual([
      expect.objectContaining({ name: "file.formbricks.format", identifier: "2" }),
    ]);
  });

  test.each([
    ["no format", undefined],
    ["format 0", 0],
    ["a fractional format", 1.5],
    ["a format as text", "1"],
  ])("refuses %s as malformed", (_label, format) => {
    const refusal = refusalOf(() =>
      readFormbricksFile(file({ formbricks: { ...file().formbricks, format } }))
    );

    expect(refusal.problemCode).toBe("formbricks_file_invalid");
    expect(refusal.invalidParams).toEqual([expect.objectContaining({ name: "file.formbricks.format" })]);
  });

  test("drops every key the format does not know, wherever it is, with one warning each", () => {
    const edited = file({ comment: "made with ChatGPT" });
    edited.formbricks = { ...edited.formbricks, editedBy: "ChatGPT" } as typeof edited.formbricks;
    const withExtras = {
      ...edited,
      survey: {
        ...survey(),
        theme: "dark",
        blocks: [
          {
            ...survey().blocks[0],
            elements: [{ ...survey().blocks[0].elements[0], tooltip: "Pick a number" }],
          },
        ],
      },
      references: { ...references(), segments: [] },
    };

    const read = readFormbricksFile(withExtras);

    expect(read.content.survey).toEqual(survey());
    expect(read.content.references).toEqual(references());
    expect(
      read.issues.map((issue) => String(issue.params?.field)).sort((a, b) => a.localeCompare(b))
    ).toEqual(
      [
        "comment",
        "formbricks.editedBy",
        "references.segments",
        "survey.blocks.0.elements.0.tooltip",
        "survey.theme",
      ].sort()
    );
    expect(read.issues.every((issue) => issue.code === "unknown_key_dropped")).toBe(true);
    expect(read.issues.every((issue) => issue.severity === "warning")).toBe(true);
  });

  test("drops the share metadata an older file carries, with one warning", () => {
    const read = readFormbricksFile(
      file({ survey: { ...survey(), metadata: { title: { "en-US": "Share title" }, ogImage: "https://x" } } })
    );

    expect(read.content.survey).toEqual(survey());
    expect(read.issues).toEqual([
      { code: "unknown_key_dropped", severity: "warning", params: { field: "survey.metadata" } },
    ]);
  });

  // ENG-7664: a Formbricks file carries no styling, so an import always gets the Workspace default kit.
  // A kit id in a file names a kit of another organization at best: it is dropped, never refused.
  test("drops a brand kit the file names, with one warning", () => {
    const read = readFormbricksFile(
      file({ survey: { ...survey(), brandKitId: "clkit0000000000000000001" } })
    );

    expect(read.content.survey).toEqual(survey());
    expect(read.issues).toEqual([
      { code: "unknown_key_dropped", severity: "warning", params: { field: "survey.brandKitId" } },
    ]);
  });

  test("drops a dotted key without following its name out of the file: Object.prototype keeps its methods", () => {
    // The survey's unknown-key issue names the key by a dotted path, so `__proto__.hasOwnProperty`
    // reads like the path survey → __proto__ → hasOwnProperty.
    const saved = Object.getOwnPropertyDescriptors(Object.prototype);
    try {
      const read = readFormbricksFileContent({
        survey: { ...survey(), "__proto__.hasOwnProperty": 1, "constructor.prototype.toString": 1 },
        references: references(),
      });

      expect(Object.getOwnPropertyDescriptors(Object.prototype)).toEqual(saved);
      expect(read.content.survey).toEqual(survey());
      expect(read.issues.map((issue) => issue.params)).toEqual([
        { field: "survey.__proto__.hasOwnProperty" },
        { field: "survey.constructor.prototype.toString" },
      ]);
    } finally {
      for (const [key, descriptor] of Object.entries(saved)) {
        // eslint-disable-next-line no-extend-native -- puts back any prototype entry a failing read deleted, so one failure does not break later tests
        if (!Object.hasOwn(Object.prototype, key)) Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  });

  test("drops a dotted key that reads like the path to a real field, and keeps the field", () => {
    const read = readFormbricksFileContent({
      survey: { ...survey(), "blocks.0.elements": 1 },
      references: references(),
    });

    expect(read.content.survey).toEqual(survey());
    expect(read.issues).toHaveLength(1);
  });

  test("drops unknown keys from the file it is given rather than from a copy of it", () => {
    // A copy of a 15 MiB file of a million small objects doubled what reading it held.
    const given = file({ junk: { a: {}, b: {} } });

    readFormbricksFile(given);

    expect(given).not.toHaveProperty("junk");
  });

  test("names the first fifty dropped keys and counts the rest in one line", () => {
    const extraKeys = Object.fromEntries(
      Array.from({ length: FORMBRICKS_FILE_MAX_REPORTED_DROPPED_KEYS + 7 }, (_, index) => [
        `x${index}`,
        index,
      ])
    );

    const read = readFormbricksFile(file({ survey: { ...survey(), ...extraKeys } }));

    expect(read.issues).toHaveLength(FORMBRICKS_FILE_MAX_REPORTED_DROPPED_KEYS + 1);
    expect(read.issues.at(-1)).toEqual({
      code: "unknown_key_dropped",
      severity: "warning",
      params: { count: 7 },
    });
  });

  test("refuses a malformed survey, naming each field from the file's root, and drops nothing quietly", () => {
    const broken = survey();
    const [element] = broken.blocks[0].elements as Record<string, unknown>[];
    delete element.headline;
    delete element.required;

    const refusal = refusalOf(() => readFormbricksFile(file({ survey: broken, extra: true })));

    expect(refusal.problemCode).toBe("formbricks_file_invalid");
    const names = refusal.invalidParams.map((param) => param.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "file.survey.blocks.0.elements.0.headline",
        "file.survey.blocks.0.elements.0.required",
      ])
    );
    expect(names.every((name) => name.startsWith("file."))).toBe(true);
  });

  test("refuses a trigger whose action class the file does not carry, and targeting naming a key it does not carry", () => {
    const appSurvey = {
      ...survey(),
      type: "app",
      distribution: { triggers: [{ actionClassId: ACTION_CLASS_ID }] },
      targeting: {
        filters: [
          {
            id: "clfilter0000000000000001",
            connector: null,
            resource: {
              id: "clresource00000000000001",
              root: { type: "attribute", contactAttributeKey: "plan" },
              qualifier: { operator: "equals" },
              value: "pro",
            },
          },
        ],
      },
    };

    const refusal = refusalOf(() => readFormbricksFile(file({ survey: appSurvey })));

    expect(refusal.problemCode).toBe("formbricks_file_invalid");
    expect(refusal.invalidParams).toEqual([
      expect.objectContaining({
        name: "file.survey.distribution.triggers.0.actionClassId",
        code: "dangling_reference",
        identifier: ACTION_CLASS_ID,
      }),
      expect.objectContaining({
        name: "file.survey.targeting.filters",
        code: "dangling_reference",
        identifier: "plan",
      }),
    ]);
  });
});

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
