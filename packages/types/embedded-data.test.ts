import { describe, expect, test } from "vitest";
import {
  ZEmbeddedData,
  ZSurveyEmbeddedData,
  getEmbeddedDataRowIssues,
  isLocalEmbeddedData,
} from "./embedded-data";
import { RESERVED_FIELD_NAMES, isWorkflowResponseValueName } from "./reserved-field-names";
import { RESERVED_DECLARED_FIELD_NAMES } from "./surveys/validation";

const localField = {
  id: "clx000000000000000000001",
  createdAt: new Date(),
  updatedAt: new Date(),
  key: null,
  name: "score",
  description: null,
  source: "computed" as const,
  dataType: "number" as const,
  defaultValue: 0,
  locked: false,
  surveyId: "clx000000000000000000002",
  workspaceId: "clx000000000000000000003",
};

const sharedField = {
  ...localField,
  key: "weighted_score",
  surveyId: null,
};

/** Collects the `path[0]` of every issue so tests can assert which field was rejected. */
const failedPaths = (input: unknown): string[] => {
  const result = ZEmbeddedData.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => String(issue.path[0]));
};

describe("ZEmbeddedData", () => {
  test("accepts a local field and a shared field", () => {
    expect(ZEmbeddedData.safeParse(localField).success).toBe(true);
    expect(ZEmbeddedData.safeParse(sharedField).success).toBe(true);
  });

  describe("local / shared derivation", () => {
    test("rejects a field that is both owned by a survey and in the library", () => {
      expect(failedPaths({ ...localField, key: "score" })).toContain("key");
    });

    test("rejects a field that is neither owned by a survey nor in the library", () => {
      expect(failedPaths({ ...localField, key: null, surveyId: null })).toContain("key");
    });

    test("isLocalEmbeddedData derives from surveyId", () => {
      expect(isLocalEmbeddedData(localField)).toBe(true);
      expect(isLocalEmbeddedData(sharedField)).toBe(false);
    });
  });

  describe("name", () => {
    test.each([
      ["", "empty"],
      ["   ", "whitespace only"],
      ["\t", "a single tab"],
    ])("rejects a %s name", (name) => {
      // `name` is the label the library and the editor render, so blank means an unreadable row.
      expect(failedPaths({ ...localField, name })).toContain("name");
    });

    test("accepts a name with surrounding whitespace without trimming it", () => {
      const result = ZEmbeddedData.safeParse({ ...localField, name: " Score " });
      expect(result.success).toBe(true);
      expect(result.data?.name).toBe(" Score ");
    });
  });

  describe("key naming rule", () => {
    test.each([
      ["Brand", "uppercase"],
      ["page-type", "hyphen"],
      ["1st_page", "leading digit"],
      ["page type", "space"],
    ])("rejects %s (%s)", (key) => {
      expect(failedPaths({ ...sharedField, key })).toContain("key");
    });

    test("accepts lowercase letters, digits and underscores", () => {
      expect(ZEmbeddedData.safeParse({ ...sharedField, key: "page_type_2" }).success).toBe(true);
    });

    test("rejects every reserved name, in any casing", () => {
      // A shared ingested field keyed `verify` or `lang` could never be filled, because ingestion
      // refuses to capture a reserved param. Blocked here so it can't be created in the first place.
      for (const reserved of RESERVED_DECLARED_FIELD_NAMES) {
        for (const candidate of [reserved, reserved.toUpperCase()]) {
          expect(failedPaths({ ...sharedField, key: candidate })).toContain("key");
        }
      }
    });

    test("rejects every reserved catalog name", () => {
      // A shared field keyed `country` could be created and filled, but the reserved read of the same
      // name would shadow it everywhere it is referenced — so it is refused at authoring time. Note
      // these names are NOT in RESERVED_DECLARED_FIELD_NAMES on purpose: that set also drives
      // ingest's capture refusal, and adding them there would stop `?country=DE` from filling the
      // hidden field of a survey that already declares one (see reserved-field-names.ts).
      for (const reserved of RESERVED_FIELD_NAMES) {
        const result = ZEmbeddedData.safeParse({ ...sharedField, key: reserved });
        expect(failedPaths({ ...sharedField, key: reserved })).toContain("key");
        expect(result.error?.issues.map((issue) => issue.message)).toContain("Key is reserved");
      }
    });

    test("grandfathers a stored key that has since become reserved, and only that key", () => {
      // A library field keyed `latitude` may predate the name joining the catalog (ENG-7817). Editing it
      // must not be refused for a key the author cannot change.
      const stored = { ...sharedField, key: "latitude" };

      expect(getEmbeddedDataRowIssues(stored, "latitude")).toEqual([]);
      expect(getEmbeddedDataRowIssues(stored).map((issue) => issue.message)).toContain("Key is reserved");
      expect(getEmbeddedDataRowIssues({ ...sharedField, key: "longitude" }, "latitude")).not.toEqual([]);
    });

    test("grandfathering keeps every other rule", () => {
      const issues = getEmbeddedDataRowIssues(
        { ...sharedField, key: "latitude", dataType: "number", defaultValue: "seven" },
        "latitude"
      );

      expect(issues.map((issue) => issue.path[0])).toEqual(["defaultValue"]);
    });

    test("accepts a name that merely contains a reserved word", () => {
      expect(ZEmbeddedData.safeParse({ ...sharedField, key: "language_pref" }).success).toBe(true);
      expect(ZEmbeddedData.safeParse({ ...sharedField, key: "country_code" }).success).toBe(true);
    });
  });

  describe("source guards", () => {
    test("rejects a reserved field as a stored row", () => {
      // Reserved fields are a code catalog (ENG-1839), never rows — in either shape.
      const asLocal = {
        ...localField,
        source: "reserved" as const,
        dataType: "string" as const,
        defaultValue: null,
      };
      const asShared = {
        ...sharedField,
        source: "reserved" as const,
        dataType: "string" as const,
        defaultValue: null,
      };
      expect(failedPaths(asLocal)).toContain("source");
      expect(failedPaths(asShared)).toContain("source");
    });

    test("rejects locked on a computed field", () => {
      expect(failedPaths({ ...localField, locked: true })).toContain("locked");
    });

    test("accepts locked on an ingested field", () => {
      const ingested = {
        ...localField,
        source: "ingested" as const,
        dataType: "string" as const,
        defaultValue: "web",
        locked: true,
      };
      expect(ZEmbeddedData.safeParse(ingested).success).toBe(true);
    });

    test("rejects a computed boolean field whose default is not a boolean (ENG-6973)", () => {
      expect(failedPaths({ ...localField, dataType: "boolean", defaultValue: "true" })).toContain(
        "defaultValue"
      );
    });

    test.each([
      ["string", ""],
      ["number", 0],
      // ENG-6935: Set value computes dates (`now()`), stored as ISO 8601 UTC strings.
      ["date", null],
      // ENG-6973: Set value assigns True, False or another true/false field.
      ["boolean", null],
      ["boolean", true],
      ["boolean", false],
    ] as const)("accepts a computed field typed as %s", (dataType, value) => {
      expect(ZEmbeddedData.safeParse({ ...localField, dataType, defaultValue: value }).success).toBe(true);
    });
  });

  describe("defaultValue must match dataType", () => {
    /** Ingested so every dataType is allowed; the computed restriction is covered above. */
    const ingested = { ...localField, source: "ingested" as const };

    test.each([
      ["number", "abc"],
      ["boolean", 0],
      ["string", true],
      ["date", "banana"],
      ["date", 20260806],
    ] as const)("rejects dataType %s with default %p", (dataType, defaultValue) => {
      expect(failedPaths({ ...ingested, dataType, defaultValue })).toContain("defaultValue");
    });

    test.each([
      ["number", 42],
      ["boolean", true],
      ["string", "web"],
      ["date", "2026-08-06"],
      ["date", "2026-08-06T10:30:00Z"],
    ] as const)("accepts dataType %s with default %p", (dataType, defaultValue) => {
      expect(ZEmbeddedData.safeParse({ ...ingested, dataType, defaultValue }).success).toBe(true);
    });

    test("accepts a null default for every dataType", () => {
      for (const dataType of ["string", "number", "boolean", "date"] as const) {
        expect(ZEmbeddedData.safeParse({ ...ingested, dataType, defaultValue: null }).success).toBe(true);
      }
    });
  });
});

describe("ZSurveyEmbeddedData", () => {
  const link = {
    id: "clx000000000000000000004",
    workspaceId: "clx000000000000000000003",
    surveyId: "clx000000000000000000002",
    embeddedDataId: "clx000000000000000000001",
    storageKey: "plan",
  };

  test("accepts a link", () => {
    expect(ZSurveyEmbeddedData.safeParse(link).success).toBe(true);
  });

  test("requires a workspaceId, since it is part of both foreign keys", () => {
    const { workspaceId: _omitted, ...withoutWorkspace } = link;
    expect(ZSurveyEmbeddedData.safeParse(withoutWorkspace).success).toBe(false);
  });

  test.each([
    ["clx000000000000000000005", "a computed field's cuid"],
    ["Brand-Name", "a legacy hidden field name with caps and a hyphen"],
    ["verify", "a reserved name a stored survey may already hold"],
    ["x".repeat(300), "a name longer than any create-time cap"],
  ])("accepts %s as a storage key (%s)", (storageKey) => {
    // Migrated fields keep the address their existing recall tokens and stored responses use, so
    // anything the ENG-1835 backfill can move has to parse here.
    expect(ZSurveyEmbeddedData.safeParse({ ...link, storageKey }).success).toBe(true);
  });

  test.each([
    ["", "empty"],
    ["   ", "whitespace only"],
    [" plan ", "padded — would never match ?plan= and counts as distinct from plan"],
    ["page type", "contains a space"],
    ["a;DROP TABLE", "outside the legacy charset"],
    ["../../etc/passwd", "outside the legacy charset"],
  ])("rejects %s as a storage key (%s)", (storageKey) => {
    // The ceiling is `isLegacyIdCharset`, which the survey load path already enforces on hidden
    // field ids — so no survey that still loads can hold a name this rejects.
    expect(ZSurveyEmbeddedData.safeParse({ ...link, storageKey }).success).toBe(false);
  });
});

describe("isWorkflowResponseValueName", () => {
  test("names the two values workflows read from every response, in any case, and no catalog field", () => {
    expect(isWorkflowResponseValueName("contactId")).toBe(true);
    expect(isWorkflowResponseValueName("RESPONSELINK")).toBe(true);
    expect(isWorkflowResponseValueName("country")).toBe(false);
  });
});
