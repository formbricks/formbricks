import { describe, expect, test } from "vitest";
import { findRepeatedViewerConditions, getEmbeddedKeyWarning } from "./viewer-access-fields";

describe("findRepeatedViewerConditions", () => {
  test("flags a later condition with the same field and attribute, not the first", () => {
    expect(
      findRepeatedViewerConditions([
        { field: "FeedbackRecords.sourceName", attributeKeyId: null },
        { field: "FeedbackRecords.metadataCountry", attributeKeyId: "key_country" },
        { field: "FeedbackRecords.sourceName", attributeKeyId: null },
      ])
    ).toEqual([2]);
  });

  test("the same field against another attribute, or another field, is not a repeat", () => {
    expect(
      findRepeatedViewerConditions([
        { field: "FeedbackRecords.metadataCountry", attributeKeyId: "key_country" },
        { field: "FeedbackRecords.metadataCountry", attributeKeyId: null },
        { field: "FeedbackRecords.language", attributeKeyId: "key_country" },
      ])
    ).toEqual([]);
  });

  test("an embedded key repeats regardless of surrounding spaces, but not of case", () => {
    expect(
      findRepeatedViewerConditions([
        { field: "ed:region", attributeKeyId: "key_region" },
        { field: "ed: region ", attributeKeyId: "key_region" },
        { field: "ed:Region", attributeKeyId: "key_region" },
      ])
    ).toEqual([1]);
  });
});

describe("getEmbeddedKeyWarning", () => {
  test("suggests the known spelling when the key differs only in case", () => {
    expect(getEmbeddedKeyWarning("country", ["Country"])).toEqual({ suggestion: "Country" });
  });

  test("an exact match wins even when another spelling appears first", () => {
    expect(getEmbeddedKeyWarning("Country", ["COUNTRY", "Country"])).toBeNull();
  });

  test("warns without a suggestion for a key outside the known keys", () => {
    expect(getEmbeddedKeyWarning("Region", ["Country"])).toEqual({ suggestion: null });
  });

  test("skips blank keys and an unavailable catalog", () => {
    expect(getEmbeddedKeyWarning("  ", ["Country"])).toBeNull();
    expect(getEmbeddedKeyWarning("country", undefined)).toBeNull();
  });
});
