import { describe, expect, test } from "vitest";
import type { TEmbeddedDataType } from "./embedded-data";
import { normalizeIngestedValue } from "./embedded-data-ingest";
import { coerceToEmbeddedDataType } from "./embedded-data-resolver";
import { ZResponseDataValue } from "./responses";

const DATA_TYPES: TEmbeddedDataType[] = ["string", "number", "boolean", "date"];

/**
 * Everything anyone might reasonably send, per type, so the round-trip invariant below is checked
 * against the same inputs the normalization table is.
 */
const CANDIDATE_INPUTS: unknown[] = [
  "hello",
  "",
  "   ",
  "0",
  "1",
  "42",
  "-3.5",
  "1e3",
  " 7 ",
  "abc",
  "true",
  "FALSE",
  " True ",
  "yes",
  "no",
  "on",
  "off",
  "maybe",
  "2026-08-06",
  "2026-08-06T10:30:00Z",
  "2026-08-06T10:30:00.123Z",
  "2026-08-06T10:30:00+02:00",
  "2026-08-06T10:30:00+0200",
  "2026-08-06T10:30:00",
  "2026-08-06 10:30",
  "2026-02-30",
  "Aug 6, 2026",
  0,
  1,
  42,
  -3.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  true,
  false,
  new Date("2026-08-06T10:30:00Z"),
];

describe("normalizeIngestedValue", () => {
  test("drops what nothing can be stored for, whatever the type", () => {
    for (const dataType of DATA_TYPES) {
      expect(normalizeIngestedValue(null, dataType)).toBeUndefined();
      expect(normalizeIngestedValue(undefined, dataType)).toBeUndefined();
      expect(normalizeIngestedValue(["a", "b"], dataType)).toBeUndefined();
      expect(normalizeIngestedValue({ row: "column" }, dataType)).toBeUndefined();
      expect(normalizeIngestedValue(new Date("nonsense"), dataType)).toBeUndefined();
    }
  });

  describe("string", () => {
    test("keeps strings verbatim, including the empty one", () => {
      expect(normalizeIngestedValue("gold", "string")).toEqual({ value: "gold" });
      expect(normalizeIngestedValue("", "string")).toEqual({ value: "" });
      expect(normalizeIngestedValue("  padded  ", "string")).toEqual({ value: "  padded  " });
    });

    test("stringifies the other scalars losslessly and never fails", () => {
      expect(normalizeIngestedValue(42, "string")).toEqual({ value: "42" });
      expect(normalizeIngestedValue(true, "string")).toEqual({ value: "true" });
      expect(normalizeIngestedValue(new Date("2026-08-06T10:30:00Z"), "string")).toEqual({
        value: "2026-08-06T10:30:00.000Z",
      });
    });
  });

  describe("number", () => {
    test("accepts numbers and numeric strings", () => {
      expect(normalizeIngestedValue(42, "number")).toEqual({ value: 42 });
      expect(normalizeIngestedValue("42", "number")).toEqual({ value: 42 });
      expect(normalizeIngestedValue(" -3.5 ", "number")).toEqual({ value: -3.5 });
      expect(normalizeIngestedValue("0", "number")).toEqual({ value: 0 });
    });

    test("keeps a non-numeric value raw and flags it, so the response still saves", () => {
      expect(normalizeIngestedValue("abc", "number")).toEqual({ value: "abc", flag: "coercion_failed" });
      expect(normalizeIngestedValue(true, "number")).toEqual({ value: "true", flag: "coercion_failed" });
    });

    test("refuses a blank string rather than reading it as zero", () => {
      expect(normalizeIngestedValue("", "number")).toEqual({ value: "", flag: "coercion_failed" });
      expect(normalizeIngestedValue("   ", "number")).toEqual({ value: "   ", flag: "coercion_failed" });
    });

    test("refuses non-finite numbers, which JSON cannot carry", () => {
      expect(normalizeIngestedValue(Number.NaN, "number")).toEqual({
        value: "NaN",
        flag: "coercion_failed",
      });
      expect(normalizeIngestedValue(Number.POSITIVE_INFINITY, "number")).toEqual({
        value: "Infinity",
        flag: "coercion_failed",
      });
    });
  });

  describe("boolean", () => {
    test("normalizes every accepted spelling onto the two strings the read seam takes", () => {
      for (const truthy of [true, 1, "true", "TRUE", " True ", "1", "yes", "on"]) {
        expect(normalizeIngestedValue(truthy, "boolean")).toEqual({ value: "true" });
      }
      for (const falsy of [false, 0, "false", "FALSE", " False ", "0", "no", "off"]) {
        expect(normalizeIngestedValue(falsy, "boolean")).toEqual({ value: "false" });
      }
    });

    test("flags anything else", () => {
      expect(normalizeIngestedValue("maybe", "boolean")).toEqual({
        value: "maybe",
        flag: "coercion_failed",
      });
      expect(normalizeIngestedValue(2, "boolean")).toEqual({ value: "2", flag: "coercion_failed" });
    });

    test("the stored form is a legal ZResponseDataValue that reads back as the boolean it came from", () => {
      // The whole round trip in one assertion, because every consumer downstream of ingest — the
      // filter, the export, the logic engines — compares against the *stored* spelling rather than
      // against a boolean (ENG-3231). Two things have to hold at once for that to be safe: the
      // stored value must fit the column's schema (so no reader has to learn a fourth value shape),
      // and the read seam must turn it back into the boolean the caller sent.
      for (const [incoming, expected] of [
        [true, true],
        ["1", true],
        ["yes", true],
        [false, false],
        ["off", false],
        [0, false],
      ] as const) {
        const normalized = normalizeIngestedValue(incoming, "boolean");

        expect(normalized?.flag).toBeUndefined();
        expect(normalized?.value).toBe(expected ? "true" : "false");
        expect(ZResponseDataValue.safeParse(normalized?.value).success).toBe(true);
        expect(coerceToEmbeddedDataType(normalized?.value, "boolean")).toBe(expected);
      }
    });
  });

  describe("date", () => {
    test("keeps a date-only value a date rather than promoting it to midnight UTC", () => {
      expect(normalizeIngestedValue("2026-08-06", "date")).toEqual({ value: "2026-08-06" });
      expect(normalizeIngestedValue(" 2026-08-06 ", "date")).toEqual({ value: "2026-08-06" });
    });

    test("passes a UTC datetime through and converts an explicit offset", () => {
      expect(normalizeIngestedValue("2026-08-06T10:30:00Z", "date")).toEqual({
        value: "2026-08-06T10:30:00Z",
      });
      expect(normalizeIngestedValue("2026-08-06T10:30:00+02:00", "date")).toEqual({
        value: "2026-08-06T08:30:00.000Z",
      });
      // `±HHMM` is not in the spec's Date Time String Format, so it is canonicalized before parsing
      // rather than handed to an engine that may or may not accept it.
      expect(normalizeIngestedValue("2026-08-06T10:30:00+0200", "date")).toEqual({
        value: "2026-08-06T08:30:00.000Z",
      });
    });

    test("reads a zone-less datetime as UTC, so the result never depends on where the contract ran", () => {
      // A local-time reading would ingest the same param as a different instant in every browser.
      expect(normalizeIngestedValue("2026-08-06T10:30:00", "date")).toEqual({
        value: "2026-08-06T10:30:00.000Z",
      });
      expect(normalizeIngestedValue("2026-08-06 10:30", "date")).toEqual({
        value: "2026-08-06T10:30:00.000Z",
      });
    });

    test("converts a Date instance", () => {
      expect(normalizeIngestedValue(new Date("2026-08-06T10:30:00Z"), "date")).toEqual({
        value: "2026-08-06T10:30:00.000Z",
      });
    });

    test("flags what Date would only guess at", () => {
      expect(normalizeIngestedValue("Aug 6, 2026", "date")).toEqual({
        value: "Aug 6, 2026",
        flag: "coercion_failed",
      });
      // A calendar date that does not exist is flagged rather than rolled forward to March 2nd.
      expect(normalizeIngestedValue("2026-02-30", "date")).toEqual({
        value: "2026-02-30",
        flag: "coercion_failed",
      });
      // Epoch numbers are ambiguous between seconds and milliseconds.
      expect(normalizeIngestedValue(1786012200000, "date")).toEqual({
        value: "1786012200000",
        flag: "coercion_failed",
      });
    });
  });

  /**
   * **The invariant that keeps the write and read seams from drifting.** Every value the normalizer
   * accepts without a flag has to survive `coerceToEmbeddedDataType`, or the field ingests
   * "successfully" and then resolves as unset — the failure mode that is invisible at the boundary
   * and only shows up as a missing value in an export weeks later.
   */
  test("everything accepted without a flag reads back as its declared type", () => {
    for (const dataType of DATA_TYPES) {
      for (const input of CANDIDATE_INPUTS) {
        const normalized = normalizeIngestedValue(input, dataType);
        if (!normalized || normalized.flag) continue;

        expect(
          coerceToEmbeddedDataType(normalized.value, dataType),
          `${dataType} accepted ${JSON.stringify(input)} as ${JSON.stringify(normalized.value)}, which the read seam refuses`
        ).not.toBeUndefined();
      }
    }
  });

  test("normalization is idempotent, so the server re-running it agrees with the client", () => {
    for (const dataType of DATA_TYPES) {
      for (const input of CANDIDATE_INPUTS) {
        const first = normalizeIngestedValue(input, dataType);
        if (!first) continue;

        const second = normalizeIngestedValue(first.value, dataType);
        expect(second?.value, `${dataType} re-normalized ${JSON.stringify(input)} differently`).toEqual(
          first.value
        );
      }
    }
  });
});
