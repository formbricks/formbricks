import {
  SCORE_VARIABLE_ID,
  countryEntry,
  makeField,
  response,
  sparseResponse,
  totalTimeEntry,
} from "./__mocks__/embedded-data-resolver-fixtures";
import { describe, expect, test } from "vitest";
import { embeddedFieldsFromLegacyInput } from "./embedded-data-mapping";
import {
  RESERVED_FIELD_CATALOG,
  type TLinkedEmbeddedField,
  type TReservedFieldCatalogEntry,
  listReadableFields,
  resolveEmbeddedValue,
} from "./embedded-data-resolver";
import type { TI18nString } from "./i18n";
import type { TSurveyBlocks } from "./surveys/blocks";
import { TSurveyElementTypeEnum } from "./surveys/elements";

describe("listReadableFields", () => {
  const blocks: TSurveyBlocks = [
    {
      id: "clx0000000000000000000b1",
      name: "Block 1",
      elements: [
        {
          id: "q1",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "What is your name?" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
        {
          id: "q2",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "<p>Rate <b>us</b></p>" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
    },
    {
      id: "clx0000000000000000000b2",
      name: "Block 2",
      elements: [
        {
          id: "q3",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "#recall:q1/fallback:there# how are you?" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
        {
          id: "q4",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
        {
          id: "q5",
          type: TSurveyElementTypeEnum.OpenText,
          headline: { default: "How likely?", de: "Wie wahrscheinlich?" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
    },
  ];

  const embeddedDataPairs: TLinkedEmbeddedField[] = [
    {
      field: makeField({ name: "Score", source: "computed", dataType: "number", defaultValue: 0 }),
      link: { storageKey: SCORE_VARIABLE_ID },
    },
    { field: makeField({ name: "Plan" }), link: { storageKey: "plan" } },
  ];

  test("returns all four groups, each entry keyed by its reference key", () => {
    const fields = listReadableFields({
      blocks,
      embeddedData: embeddedDataPairs,
      reservedEntries: [countryEntry, totalTimeEntry],
      contactAttributeKeys: [
        { key: "email", name: "Email address" },
        { key: "user_id", name: null },
      ],
    });

    expect(fields.question.map((field) => field.key)).toEqual(["q1", "q2", "q3", "q4", "q5"]);
    expect(fields.embeddedData).toEqual([
      { key: SCORE_VARIABLE_ID, label: "Score" },
      { key: "plan", label: "Plan" },
    ]);
    expect(fields.reserved).toEqual([
      { key: "country", label: "Country" },
      { key: "total_time", label: "Total Time" },
    ]);
    expect(fields.contactAttribute).toEqual([
      { key: "email", label: "Email address" },
      { key: "user_id", label: "user_id" },
    ]);
  });

  // A draft or migrated block can be stored without `elements` (ENG-2497).
  test("a block with no elements array adds no question fields", () => {
    const fields = listReadableFields({
      blocks: [
        { id: "clx0000000000000000000b0", name: "Legacy" } as unknown as TSurveyBlocks[number],
        ...blocks,
      ],
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.question.map((field) => field.key)).toEqual(["q1", "q2", "q3", "q4", "q5"]);
  });

  test("one Embedded Data group carries every source and dataType in the definitions' order", () => {
    // ENG-1853: the pickers draw one group where they used to draw Variables and Hidden Fields, so
    // this list is the group. A row's source and type decide its icon and its operators at the call
    // site, but never which group it lands in, and the order is the definitions' own.
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [
        { field: makeField({ name: "Plan tier" }), link: { storageKey: "plan" } },
        {
          field: makeField({ name: "Seats", source: "computed", dataType: "number", defaultValue: 0 }),
          link: { storageKey: "seats" },
        },
        { field: makeField({ name: "Is trial", dataType: "boolean" }), link: { storageKey: "is_trial" } },
        { field: makeField({ name: "Signed up", dataType: "date" }), link: { storageKey: "signed_up" } },
      ],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.embeddedData).toEqual([
      { key: "plan", label: "Plan tier" },
      { key: "seats", label: "Seats" },
      { key: "is_trial", label: "Is trial" },
      { key: "signed_up", label: "Signed up" },
    ]);
  });

  test("a shared field carries its library key as the secondary label, a survey-owned one does not", () => {
    // The name is workspace-wide prose and the key is the identifier a URL parameter actually
    // spells; the two are edited independently, so someone who knows only the key needs the key on
    // the row to find the field at all. A local field has no library key and shows one string.
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [
        { field: makeField({ name: "Plan tier", key: "plan_tier" }), link: { storageKey: "plan" } },
        { field: makeField({ name: "Referrer", key: null }), link: { storageKey: "ref" } },
      ],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.embeddedData).toEqual([
      { key: "plan", label: "Plan tier", secondaryLabel: "plan_tier" },
      { key: "ref", label: "Referrer" },
    ]);
    // Absent rather than null, so a consumer can test it with a plain truthiness check.
    expect(fields.embeddedData[1].secondaryLabel).toBeUndefined();
  });

  test("the storage key labels a blank-named field and is never the secondary label", () => {
    // Repeating the storage key under every local field's name would be noise on the common case,
    // so the fallback is the label itself — one row, one string.
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [{ field: makeField({ name: "   " }), link: { storageKey: "plan" } }],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.embeddedData).toEqual([{ key: "plan", label: "plan" }]);
  });

  test("question labels come from headlines: HTML stripped, recall flattened, empty falls back to id", () => {
    const fields = listReadableFields({
      blocks,
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.question).toEqual([
      { key: "q1", label: "What is your name?" },
      { key: "q2", label: "Rate us" },
      { key: "q3", label: "___ how are you?" },
      { key: "q4", label: "q4" },
      { key: "q5", label: "How likely?" },
    ]);
  });

  test("resolves headlines for the requested language, falling back to default", () => {
    const fields = listReadableFields({
      blocks,
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
      languageCode: "de",
    });

    const q5 = fields.question.find((field) => field.key === "q5");
    const q1 = fields.question.find((field) => field.key === "q1");
    expect(q5?.label).toBe("Wie wahrscheinlich?");
    expect(q1?.label).toBe("What is your name?");
  });

  const singleElementBlocks = (elementId: string, headline: TI18nString): TSurveyBlocks => [
    {
      id: "clx0000000000000000000b3",
      name: "Block",
      elements: [
        {
          id: elementId,
          type: TSurveyElementTypeEnum.OpenText,
          headline,
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
    },
  ];

  test("a blank locale entry falls back to the default headline, not to a blank label", () => {
    // Blank locale entries are a real stored shape; today's apps/web picker labels this case with
    // the bare element id (its getLocalizedValue has no default fallback) — this pins the improved,
    // packages/surveys-style semantics the module documents.
    const fields = listReadableFields({
      blocks: singleElementBlocks("q6", { default: "How likely?", de: "" }),
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
      languageCode: "de",
    });

    expect(fields.question).toEqual([{ key: "q6", label: "How likely?" }]);
  });

  test("flattens every recall token in a headline, not only the first", () => {
    const fields = listReadableFields({
      blocks: singleElementBlocks("q7", {
        default: "#recall:q1/fallback:a# and #recall:q2/fallback:b#",
      }),
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.question).toEqual([{ key: "q7", label: "___ and ___" }]);
  });

  test("a non-string default in unparsed survey JSON degrades to the id fallback instead of throwing", () => {
    // prisma-json-types reads skip zod, so dirty i18n objects are representable at runtime.
    const dirtyHeadline = { default: 42 } as unknown as TI18nString;
    const fields = listReadableFields({
      blocks: singleElementBlocks("q8", dirtyHeadline),
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.question).toEqual([{ key: "q8", label: "q8" }]);
  });

  test("reserved labels fall back to the entry name when title-casing yields nothing", () => {
    const underscoreEntry: TReservedFieldCatalogEntry = {
      name: "_",
      dataType: "string",
      availability: "server",
      privacy: "keep",
      display: "none",
      capturedWhen: { kind: "always" },
      read: () => undefined,
    };
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [],
      reservedEntries: [underscoreEntry],
      contactAttributeKeys: [],
    });

    expect(fields.reserved).toEqual([{ key: "_", label: "_" }]);
  });

  test("camelCase reserved names get a spaced label, not a run-together one", () => {
    // The catalog names mirror the `meta` keys they read, so they are camelCase rather than
    // snake_case. Labelling them with the snake_case formatter alone rendered "DurationSeconds" in
    // the pickers, and made the Playwright assertions that a server-only field is ABSENT pass for the
    // wrong reason: they searched for "Duration Seconds", a string nothing ever rendered.
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [],
      reservedEntries: RESERVED_FIELD_CATALOG.filter((entry) =>
        ["durationSeconds", "ipAddress", "responseId"].includes(entry.name)
      ),
      contactAttributeKeys: [],
    });

    expect(fields.reserved).toEqual([
      { key: "ipAddress", label: "Ip Address" },
      { key: "responseId", label: "Response Id" },
      { key: "durationSeconds", label: "Duration Seconds" },
    ]);
  });

  test("embedded data labels fall back to the storageKey when the definition name is blank", () => {
    // ZEmbeddedData forbids blank names, but derived legacy pairs carry plain variable names.
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [{ field: makeField({ name: "   " }), link: { storageKey: "plan" } }],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.embeddedData).toEqual([{ key: "plan", label: "plan" }]);
  });

  test("contact attribute labels fall back to the key when the name is blank", () => {
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [{ key: "user_id", name: "" }],
    });

    expect(fields.contactAttribute).toEqual([{ key: "user_id", label: "user_id" }]);
  });

  test("returns four empty groups for empty inputs", () => {
    const fields = listReadableFields({
      blocks: [],
      embeddedData: [],
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields).toStrictEqual({ question: [], embeddedData: [], reserved: [], contactAttribute: [] });
  });
});

describe("embeddedFieldsFromLegacyInput", () => {
  const legacySurvey = {
    variables: [
      { id: "clx0000000000000000000v1", name: "score", type: "number" as const, value: 10 },
      { id: "clx0000000000000000000v3", name: "plan_name", type: "text" as const, value: "basic" },
    ],
    hiddenFields: { enabled: true, fieldIds: ["source_page", "Coupon-Code"] },
  };

  test("maps a variable to a computed field addressed by its existing cuid", () => {
    const [scorePair] = embeddedFieldsFromLegacyInput(legacySurvey);
    expect(scorePair).toStrictEqual({
      field: {
        key: null,
        name: "score",
        source: "computed",
        dataType: "number",
        defaultValue: 10,
        locked: false,
      },
      link: { storageKey: "clx0000000000000000000v1" },
    });
  });

  test("maps a text variable to a string field with its value as default", () => {
    const pairs = embeddedFieldsFromLegacyInput(legacySurvey);
    expect(pairs[1]).toStrictEqual({
      field: {
        key: null,
        name: "plan_name",
        source: "computed",
        dataType: "string",
        defaultValue: "basic",
        locked: false,
      },
      link: { storageKey: "clx0000000000000000000v3" },
    });
  });

  test("maps hidden fields to ingested string fields addressed by name, keeping legacy spellings", () => {
    const pairs = embeddedFieldsFromLegacyInput(legacySurvey);
    expect(pairs.slice(2)).toStrictEqual([
      {
        field: {
          key: null,
          name: "source_page",
          source: "ingested",
          dataType: "string",
          defaultValue: null,
          locked: false,
        },
        link: { storageKey: "source_page" },
      },
      {
        field: {
          key: null,
          name: "Coupon-Code",
          source: "ingested",
          dataType: "string",
          defaultValue: null,
          locked: false,
        },
        link: { storageKey: "Coupon-Code" },
      },
    ]);
  });

  test("derives declared hidden fields even when hiddenFields is disabled", () => {
    // Recall and logic consult fieldIds alone today — and the link-survey URL path ingests values
    // even when disabled — so deriving must not hide fields that may hold data.
    const pairs = embeddedFieldsFromLegacyInput({
      variables: [],
      hiddenFields: { enabled: false, fieldIds: ["plan"] },
    });
    expect(pairs).toHaveLength(1);
    expect(pairs[0].link.storageKey).toBe("plan");
  });

  test("handles absent fieldIds and fully empty declarations", () => {
    expect(embeddedFieldsFromLegacyInput({ variables: [], hiddenFields: { enabled: true } })).toEqual([]);
    expect(
      embeddedFieldsFromLegacyInput({ variables: [], hiddenFields: { enabled: false, fieldIds: [] } })
    ).toEqual([]);
  });

  test("derived pairs resolve end-to-end through resolveEmbeddedValue", () => {
    const pairs = embeddedFieldsFromLegacyInput(legacySurvey);

    // The variable's value arrives under its cuid in response.variables.
    expect(resolveEmbeddedValue(pairs[0], response)).toBe(42);
    // No stored value → the variable's declared value serves as the default.
    expect(resolveEmbeddedValue(pairs[0], sparseResponse)).toBe(10);
    // Hidden fields read response.data under their name; absent ones stay unset (null default).
    expect(resolveEmbeddedValue(pairs[2], sparseResponse)).toBeUndefined();
  });

  test("derived pairs enumerate through listReadableFields keyed by storageKey", () => {
    const fields = listReadableFields({
      blocks: [],
      embeddedData: embeddedFieldsFromLegacyInput(legacySurvey),
      reservedEntries: [],
      contactAttributeKeys: [],
    });

    expect(fields.embeddedData).toEqual([
      { key: "clx0000000000000000000v1", label: "score" },
      { key: "clx0000000000000000000v3", label: "plan_name" },
      { key: "source_page", label: "source_page" },
      { key: "Coupon-Code", label: "Coupon-Code" },
    ]);
  });
});
