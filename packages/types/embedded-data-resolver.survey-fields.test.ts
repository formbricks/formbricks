import { describe, expect, test } from "vitest";
import { z } from "zod";
import { ZLinkedEmbeddedField } from "./embedded-data";
import { type TLegacyEmbeddedFields, embeddedFieldsFromLegacyInput } from "./embedded-data-mapping";
import {
  RESERVED_FIELD_CATALOG,
  type TEmbeddedFieldsSurvey,
  type TEmbeddedValueResponse,
  type TLinkedEmbeddedField,
  findComputedEmbeddedField,
  getComputedEmbeddedFields,
  getComputedFieldDataType,
  getIngestedEmbeddedFields,
  getIngestedStorageKeys,
  getLogicVariableValue,
  getSurveyEmbeddedFields,
  listDisplayableReservedFields,
} from "./embedded-data-resolver";

describe("getSurveyEmbeddedFields", () => {
  // A survey still carrying the legacy keys beside (or instead of) its rows: the accessor reads only
  // the rows, since the legacy keys are derived from them at the read seam (ENG-2404).
  const legacySurvey: TEmbeddedFieldsSurvey & TLegacyEmbeddedFields = {
    variables: [{ id: "clx0000000000000000000v1", name: "score", type: "number" as const, value: 10 }],
    hiddenFields: { enabled: true, fieldIds: ["source_page"] },
  };

  const rows: TLinkedEmbeddedField[] = [
    {
      field: {
        key: null,
        name: "renamed_score",
        source: "computed",
        dataType: "number",
        defaultValue: 7,
        locked: false,
      },
      link: { storageKey: "clx0000000000000000000v1" },
    },
  ];

  test("uses the joined rows when the survey carries them", () => {
    expect(getSurveyEmbeddedFields({ ...legacySurvey, embeddedFields: rows })).toStrictEqual(rows);
  });

  test("reports nothing when the select omitted the join, rather than reading the legacy keys", () => {
    // ENG-2412 removed the legacy fallback: the rows are the whole answer. The consequence is that
    // every survey select reaching a reader has to carry `selectSurveyEmbeddedDataLinks` — one that
    // does not makes the survey read as having no Embedded Data at all.
    expect(getSurveyEmbeddedFields(legacySurvey)).toStrictEqual([]);
    expect(getSurveyEmbeddedFields({ ...legacySurvey, embeddedFields: null })).toStrictEqual([]);
    expect(embeddedFieldsFromLegacyInput(legacySurvey)).not.toStrictEqual([]);
  });

  test("an empty row list means no fields, so deleting a survey's rows removes them", () => {
    // Previously this fell back to the legacy columns, which is why deleting a survey's rows made its
    // fields reappear. Now they disappear, which is what the tables being the source of truth means.
    expect(getSurveyEmbeddedFields({ ...legacySurvey, embeddedFields: [] })).toStrictEqual([]);
  });

  test("a survey with no fields at all answers [] through either path", () => {
    const empty: TEmbeddedFieldsSurvey & TLegacyEmbeddedFields = {
      variables: [],
      hiddenFields: { enabled: false, fieldIds: [] },
    };
    expect(getSurveyEmbeddedFields(empty)).toEqual([]);
    expect(getSurveyEmbeddedFields({ ...empty, embeddedFields: [] })).toEqual([]);
  });

  test("partitions by source, preserving the inlined order within each group", () => {
    const survey = {
      ...legacySurvey,
      embeddedFields: [
        ...rows,
        {
          field: {
            key: null,
            name: "utm_source",
            source: "ingested" as const,
            dataType: "string" as const,
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "utm_source" },
        },
        {
          field: {
            key: null,
            name: "plan",
            source: "ingested" as const,
            dataType: "string" as const,
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "plan" },
        },
      ],
    };

    expect(getComputedEmbeddedFields(survey)).toStrictEqual([rows[0]]);
    expect(getIngestedStorageKeys(survey)).toStrictEqual(["utm_source", "plan"]);
    expect(getIngestedEmbeddedFields(survey).map(({ field }) => field.name)).toStrictEqual([
      "utm_source",
      "plan",
    ]);
  });

  test("the partitions report nothing too, rather than falling back independently", () => {
    expect(getComputedEmbeddedFields(legacySurvey)).toStrictEqual([]);
    expect(getIngestedStorageKeys(legacySurvey)).toStrictEqual([]);
  });
});

describe("ZLinkedEmbeddedField mirrors TLinkedEmbeddedField", () => {
  const pair: TLinkedEmbeddedField = {
    field: {
      key: null,
      name: "score",
      source: "computed",
      dataType: "number",
      defaultValue: 10,
      locked: false,
    },
    link: { storageKey: "clx0000000000000000000v1" },
  };

  test("a TLinkedEmbeddedField parses, and the parsed value is assignable back", () => {
    const parsed = ZLinkedEmbeddedField.parse(pair);
    // Compile-time half of the check: the inferred type must satisfy the interface, and vice versa.
    const roundTripped: TLinkedEmbeddedField = parsed;
    const asSchemaType: z.infer<typeof ZLinkedEmbeddedField> = pair;
    expect(roundTripped).toStrictEqual(pair);
    expect(asSchemaType).toStrictEqual(pair);
  });

  test("every field embeddedFieldsFromLegacyInput produces round-trips through the schema", () => {
    const derived = embeddedFieldsFromLegacyInput({
      variables: [
        { id: "clx0000000000000000000v1", name: "score", type: "number", value: 10 },
        { id: "clx0000000000000000000v3", name: "plan_name", type: "text", value: "basic" },
      ],
      hiddenFields: { enabled: true, fieldIds: ["source_page", "Coupon-Code"] },
    });

    expect(z.array(ZLinkedEmbeddedField).parse(derived)).toStrictEqual(derived);
  });

  test("strips nothing the readers need, and rejects a blank name or storage key", () => {
    // The valid pair parses, so the rejections below are the rules firing and not the whole shape
    // being refused.
    expect(ZLinkedEmbeddedField.safeParse(pair).success).toBe(true);

    expect(ZLinkedEmbeddedField.safeParse({ ...pair, field: { ...pair.field, name: "  " } }).success).toBe(
      false
    );
    expect(ZLinkedEmbeddedField.safeParse({ ...pair, link: { storageKey: "" } }).success).toBe(false);
    // Whitespace-only, not just empty: an ingested field's storage key is its URL param name, so a
    // padded `" plan "` would never match `?plan=` while still counting as a distinct field under
    // `@@unique([surveyId, storageKey])`. Rejected twice over — by the blank check and by the
    // legacy-charset rule — so removing either one alone keeps this passing.
    expect(ZLinkedEmbeddedField.safeParse({ ...pair, link: { storageKey: "  " } }).success).toBe(false);
  });
});

/**
 * The logic engines' read of a computed field. Lives here because
 * `packages/surveys/src/lib/logic.ts` and `apps/web/lib/surveyLogic/utils.ts` are near-copies and
 * both consume it — one definition of the value-preservation rule instead of two that can drift.
 */
describe("getLogicVariableValue", () => {
  const computedField = (storageKey: string, dataType: "number" | "string", defaultValue: number | string) =>
    ({
      field: {
        key: null,
        name: storageKey,
        source: "computed" as const,
        dataType,
        defaultValue,
        locked: false,
      },
      link: { storageKey },
    }) satisfies TLinkedEmbeddedField;

  const numberField = computedField("score", "number", 5);
  const textField = computedField("tier", "string", "gold");
  const fields = [numberField, textField];

  test("reads a true/false field as the spelling conditions compare it with (ENG-6973)", () => {
    const flag = {
      field: {
        ...computedField("qualified", "string", "").field,
        dataType: "boolean" as const,
        defaultValue: null,
      },
      link: { storageKey: "qualified" },
    } satisfies TLinkedEmbeddedField;

    expect(getLogicVariableValue([flag], "qualified", { qualified: true })).toBe("true");
    // A stored false is a value, not "unset".
    expect(getLogicVariableValue([flag], "qualified", { qualified: false })).toBe("false");
    expect(getLogicVariableValue([flag], "qualified", { qualified: "FALSE" })).toBe("false");
    expect(getLogicVariableValue([flag], "qualified", {})).toBe("");
  });

  test("reads a stored value under the field's declared type", () => {
    expect(getLogicVariableValue(fields, "score", { score: 42 })).toBe(42);
    expect(getLogicVariableValue(fields, "tier", { tier: "silver" })).toBe("silver");
  });

  test("a number field coerces its stored value, numeric strings included", () => {
    expect(getLogicVariableValue(fields, "score", { score: "42" })).toBe(42);
  });

  test("a number field reads a stored true/false as 0, never as 1 (ENG-6973)", () => {
    expect(getLogicVariableValue(fields, "score", { score: true })).toBe(0);
    expect(getLogicVariableValue(fields, "score", { score: false })).toBe(0);
  });

  // The four cases below are the deltas `resolveEmbeddedValue` deliberately does not reproduce.
  // Swapping this helper onto it would change what already-stored responses evaluate to, and
  // responses are never migrated — so each one is asserted against the declared default it must NOT
  // fall back to.
  test("delta (a): a non-numeric stored value is 0, never the declared default", () => {
    expect(getLogicVariableValue(fields, "score", { score: "abc" })).toBe(0);
  });

  test('delta (a): a string field holding 0 is "", never "0"', () => {
    expect(getLogicVariableValue(fields, "tier", { tier: 0 })).toBe("");
  });

  test('delta (d): a response missing the key is 0 / "", never the declared default', () => {
    expect(getLogicVariableValue(fields, "score", {})).toBe(0);
    expect(getLogicVariableValue(fields, "tier", {})).toBe("");
  });

  test("a key the survey does not declare resolves to undefined, not to a coerced blank", () => {
    // Distinct from the "missing value" cases above: there is no field, so there is no type to
    // evaluate under, and the caller must be able to tell the two apart.
    expect(getLogicVariableValue(fields, "deleted_variable", { deleted_variable: 7 })).toBeUndefined();
  });
});

describe("getComputedFieldDataType", () => {
  const fields: TLinkedEmbeddedField[] = [
    {
      field: {
        key: null,
        name: "score",
        source: "computed",
        dataType: "number",
        defaultValue: 5,
        locked: false,
      },
      link: { storageKey: "score" },
    },
  ];

  test("answers the declared type", () => {
    expect(getComputedFieldDataType(fields, "score")).toBe("number");
  });

  test("answers undefined for a field the survey no longer declares, instead of throwing", () => {
    // The guard both engines depend on: this runs before the operator switch, and a throw here is
    // swallowed by `evaluateSingleCondition`'s try/catch into a silent `false`.
    expect(getComputedFieldDataType(fields, "deleted_variable")).toBeUndefined();
    expect(findComputedEmbeddedField(fields, "deleted_variable")).toBeUndefined();
  });
});

describe("listDisplayableReservedFields", () => {
  /** Every Tier-1 location captured, with IP capture on. Local rather than shared, so the display
   * assertions below cannot be broken by an edit made for a projection test. */
  const captured: TEmbeddedValueResponse = {
    id: "clx0000000000000000000r9",
    surveyId: "clx0000000000000000000s9",
    createdAt: new Date("2026-08-01T09:00:00.000Z"),
    updatedAt: new Date("2026-08-01T09:02:30.000Z"),
    finished: true,
    language: "de",
    data: { plan: "premium" },
    variables: {},
    ttc: { _total: 90_400 },
    meta: {
      source: "link",
      url: "https://example.com/pricing?utm_source=news&email=a@b.co",
      userAgent: { browser: "Chrome", os: "macOS", device: "desktop" },
      country: "DE",
      action: "Clicked Upgrade",
      ipAddress: "203.0.113.7",
      pagePath: "/pricing",
      pageReferrer: "https://news.example.org/weekly?issue=42",
      utmSource: "news",
      utmMedium: "email",
      utmCampaign: "august-launch",
      utmTerm: "pricing",
      utmContent: "hero-cta",
      screenWidth: 2560,
      screenHeight: 1440,
      viewportWidth: 1280,
      viewportHeight: 800,
      timezone: "Europe/Berlin",
      locale: "de-AT",
      visitPagesViewed: 4,
      visitUniquePagesViewed: 3,
      visitTimeOnSite: 125,
      visitEntryReferrer: "https://www.google.com/",
      visitUrls: "/ · /pricing · /plans · /pricing",
      openedByCreativeId: "clh7m1qkx0000qwer1234abcd",
      openedByCreativeName: "Feedback tab",
      latitude: 38.9,
      longitude: -77.04,
    },
    inviteId: "clin1234567890123456789012",
  };

  const names = (display: "primary" | "secondary" | "none", fieldsResponse = captured): string[] =>
    listDisplayableReservedFields(RESERVED_FIELD_CATALOG, fieldsResponse, display).map(
      ({ entry }) => entry.name
    );

  test("primary is exactly the seven both surfaces already showed", () => {
    // Pinned as a literal list, unlike the availability-derived assertions elsewhere: this set is a
    // product decision about what an existing response card and table look like, so a catalog entry
    // that silently joined it would be a visible regression rather than a new feature.
    expect(names("primary")).toStrictEqual([
      "source",
      "url",
      "country",
      "action",
      "browser",
      "os",
      "deviceType",
    ]);
  });

  test("secondary carries the location, the browser-runtime context and the visit, plus ipAddress, the opening creative and the invite", () => {
    expect(names("secondary")).toStrictEqual([
      "latitude",
      "longitude",
      "ipAddress",
      "pagePath",
      "pageReferrer",
      "utmSource",
      "utmMedium",
      "utmCampaign",
      "utmTerm",
      "utmContent",
      "screenWidth",
      "screenHeight",
      "viewportWidth",
      "viewportHeight",
      "timezone",
      "locale",
      "visitPagesViewed",
      "visitUniquePagesViewed",
      "visitTimeOnSite",
      "visitEntryReferrer",
      "visitUrls",
      "openedByCreativeId",
      "openedByCreativeName",
      "inviteId",
    ]);
  });

  test("the three groups partition the catalog — no entry is listed twice or not at all", () => {
    expect([...names("primary"), ...names("secondary"), ...names("none")].sort()).toStrictEqual(
      RESERVED_FIELD_CATALOG.map((entry) => entry.name).sort()
    );
  });

  test("a response that carries nothing yields nothing — no empty rows, no placeholders", () => {
    // The pre-ENG-1841 case, and the acceptance criterion: such a response must render exactly as it
    // did before. Values are omitted, not blanked, so the surfaces need no rule of their own.
    const sparse = { ...captured, meta: {}, inviteId: null };

    expect(names("secondary", sparse)).toStrictEqual([]);
    // The primary group survives on whatever is not in `meta`: nothing here, since all seven read it.
    expect(names("primary", sparse)).toStrictEqual([]);
  });

  test("with the drop fields anonymized away, they are absent rather than blank", () => {
    // `anonymize.ts` removes the keys at ingest, so this needs no read-time policy of its own —
    // duplicating that decision is how the two would drift.
    const anonymized = {
      ...captured,
      meta: { source: "link", url: "https://example.com/pricing", pagePath: "/pricing" },
    };

    expect(names("primary", anonymized)).toStrictEqual(["source", "url"]);
    // The invite's ID is not respondent context, and it is not in `meta`: anonymizing keeps it.
    expect(names("secondary", anonymized)).toStrictEqual(["pagePath", "inviteId"]);
  });

  test("values are rendered strings, and inherit the projection's redaction", () => {
    const fields = listDisplayableReservedFields(RESERVED_FIELD_CATALOG, captured, "primary");

    // `url` is `privacy: "redactQuery"`, so a display surface shows origin + path — the same value
    // recall gets, from the same projection, rather than a second reading of `meta.url`.
    expect(fields.find(({ entry }) => entry.name === "url")?.value).toBe("https://example.com/pricing");
    for (const { value } of fields) {
      expect(typeof value).toBe("string");
    }
  });

  test("numbers and booleans arrive as strings a surface can render directly", () => {
    const secondary = listDisplayableReservedFields(RESERVED_FIELD_CATALOG, captured, "secondary");

    expect(secondary.find(({ entry }) => entry.name === "viewportWidth")?.value).toBe("1280");
  });

  test("it does NOT drop an entry the survey declares — a display surface shows both", () => {
    // Unlike the value maps (ENG-2538), which must pick one meaning for a name. Here the author needs
    // to see their own field in its own section AND what was auto-captured, so this takes no survey.
    expect(names("primary")).toContain("country");
  });

  test("order follows the catalog, not the response", () => {
    // So a surface rendering these gets a stable order across responses without sorting.
    expect(names("primary")).toStrictEqual(
      RESERVED_FIELD_CATALOG.filter((entry) => entry.display === "primary").map((entry) => entry.name)
    );
  });
});
