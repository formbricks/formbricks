import { ACTION_CLASS_ID, file, references, refusalOf, survey } from "./__mocks__/read-setup";
import { describe, expect, test } from "vitest";
import {
  FORMBRICKS_FILE_MAX_APP_VERSION_CHARS,
  FORMBRICKS_FILE_MAX_DEFAULT_VALUE_CHARS,
  FORMBRICKS_FILE_MAX_DESCRIPTION_CHARS,
  FORMBRICKS_FILE_MAX_KEY_CHARS,
  FORMBRICKS_FILE_MAX_LANGUAGE_CODE_CHARS,
  FORMBRICKS_FILE_MAX_NAME_CHARS,
  FORMBRICKS_FILE_MAX_NO_CODE_CONFIG_CHARS,
  FORMBRICKS_FILE_MAX_REPORTED_DROPPED_KEYS,
  FORMBRICKS_FILE_MAX_SCHEMA_URL_CHARS,
} from "./limits";
import { readFormbricksFile, readFormbricksFileContent } from "./read";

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
    ).toEqual([
      "comment",
      "formbricks.editedBy",
      "references.segments",
      "survey.blocks.0.elements.0.tooltip",
      "survey.theme",
    ]);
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
