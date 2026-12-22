import {
  DUAL_KEY,
  SCORE_VARIABLE_ID,
  browserEntry,
  completedEntry,
  countryEntry,
  languageEntry,
  makeField,
  response,
  sparseResponse,
  startedAtEntry,
  totalTimeEntry,
} from "./__mocks__/embedded-data-resolver-fixtures";
import { describe, expect, test } from "vitest";
import { ZEmbeddedData } from "./embedded-data";
import {
  type TEmbeddedValueRef,
  type TEmbeddedValueResponse,
  type TLinkedEmbeddedField,
  type TReservedFieldCatalogEntry,
  coerceToEmbeddedDataType,
  redactUrlQuery,
  resolveEmbeddedValue,
} from "./embedded-data-resolver";

const resolve = (
  field: TLinkedEmbeddedField["field"],
  storageKey: string,
  onResponse: TEmbeddedValueResponse = response
) => resolveEmbeddedValue({ field, link: { storageKey } }, onResponse);

describe("resolveEmbeddedValue", () => {
  describe("computed fields read response.variables", () => {
    test("returns the value stored under the link's storageKey", () => {
      const field = makeField({ source: "computed", dataType: "number", defaultValue: 0 });
      expect(resolve(field, SCORE_VARIABLE_ID)).toBe(42);
    });

    test("reads variables, never data, when the same key exists in both", () => {
      const field = makeField({ source: "computed" });
      expect(resolve(field, DUAL_KEY)).toBe("from-variables");
    });

    test("coerces a string stored in variables to the field's number dataType", () => {
      const field = makeField({ source: "computed", dataType: "number" });
      const withStringScore: TEmbeddedValueResponse = {
        ...response,
        variables: { [SCORE_VARIABLE_ID]: "42" },
      };
      expect(resolve(field, SCORE_VARIABLE_ID, withStringScore)).toBe(42);
    });
  });

  describe("ingested fields read response.data", () => {
    test("returns the value stored under the link's storageKey", () => {
      expect(resolve(makeField(), "plan")).toBe("premium");
    });

    test("reads data, never variables, when the same key exists in both", () => {
      expect(resolve(makeField(), DUAL_KEY)).toBe("from-data");
    });

    test("coerces a string answer to the field's number dataType", () => {
      const field = makeField({ dataType: "number" });
      expect(resolve(field, "seats")).toBe(25);
    });

    test('treats "0" as a present number value, not as missing', () => {
      const field = makeField({ dataType: "number", defaultValue: 9 });
      expect(resolve(field, "zero")).toBe(0);
    });

    test("treats an empty string as a present string value, not as missing", () => {
      const field = makeField({ defaultValue: "fallback" });
      expect(resolve(field, "empty")).toBe("");
    });
  });

  describe("reserved catalog entries read through their typed accessor", () => {
    test("resolves a meta field", () => {
      expect(resolveEmbeddedValue({ entry: countryEntry }, response)).toBe("DE");
    });

    test("resolves a nested meta.userAgent field", () => {
      expect(resolveEmbeddedValue({ entry: browserEntry }, response)).toBe("Chrome");
    });

    test("resolves ttc._total", () => {
      expect(resolveEmbeddedValue({ entry: totalTimeEntry }, response)).toBe(30_000);
    });

    test("resolves a top-level field", () => {
      expect(resolveEmbeddedValue({ entry: languageEntry }, response)).toBe("de");
    });

    test("resolves a boolean field, where false is a value and not a gap", () => {
      expect(resolveEmbeddedValue({ entry: completedEntry }, response)).toBe(true);
      expect(resolveEmbeddedValue({ entry: completedEntry }, sparseResponse)).toBe(false);
    });

    test("resolves a Date-backed date field to its ISO string", () => {
      expect(resolveEmbeddedValue({ entry: startedAtEntry }, response)).toBe("2026-08-01T09:00:00.000Z");
    });

    test("returns undefined when the accessor finds nothing (no default tier for reserved)", () => {
      expect(resolveEmbeddedValue({ entry: countryEntry }, sparseResponse)).toBeUndefined();
      expect(resolveEmbeddedValue({ entry: totalTimeEntry }, sparseResponse)).toBeUndefined();
      expect(resolveEmbeddedValue({ entry: languageEntry }, sparseResponse)).toBeUndefined();
    });

    test("returns undefined for a stored row that claims source reserved", () => {
      // ZEmbeddedData rejects such rows; this arm only defends against data that skipped the schema.
      const field = makeField({ source: "reserved", defaultValue: "should-not-surface" });
      expect(resolve(field, "plan")).toBeUndefined();
    });

    test("a throwing accessor reads as missing instead of crashing the resolve", () => {
      const hostnameEntry: TReservedFieldCatalogEntry = {
        name: "hostname",
        dataType: "string",
        availability: "client",
        privacy: "redactQuery",
        display: "none",
        capturedWhen: { kind: "always" },
        read: (r) => new URL(r.meta.url ?? "").hostname,
      };
      // sparseResponse has no meta.url, so the accessor throws on `new URL("")` — the resolver must
      // treat that like every other dirty input: one field unset, no exception escaping.
      expect(resolveEmbeddedValue({ entry: hostnameEntry }, sparseResponse)).toBeUndefined();
      expect(resolveEmbeddedValue({ entry: hostnameEntry }, response)).toBe("example.com");
    });
  });

  describe("locked ingested fields", () => {
    test("resolve to the default even when data holds a value", () => {
      const field = makeField({ locked: true, defaultValue: "enterprise" });
      expect(resolve(field, "plan")).toBe("enterprise");
    });

    test("resolve to undefined when locked with no default, ignoring the stored value", () => {
      const field = makeField({ locked: true, defaultValue: null });
      expect(resolve(field, "plan")).toBeUndefined();
    });

    test("locked is ignored for computed fields, which never receive outside writes", () => {
      const field = makeField({ source: "computed", dataType: "number", locked: true, defaultValue: 0 });
      expect(resolve(field, SCORE_VARIABLE_ID)).toBe(42);
    });
  });

  describe("missing values fall back to defaultValue, then to undefined", () => {
    test("missing ingested value returns the default", () => {
      const field = makeField({ defaultValue: "fallback" });
      expect(resolve(field, "not-captured")).toBe("fallback");
    });

    test("missing ingested value with a null default returns undefined", () => {
      expect(resolve(makeField(), "not-captured")).toBeUndefined();
    });

    test("missing computed value returns the default", () => {
      const field = makeField({ source: "computed", dataType: "number", defaultValue: 0 });
      expect(resolve(field, "clx0000000000000000000v9")).toBe(0);
    });

    test("an uncoercible stored value is treated as missing and falls to the default", () => {
      const field = makeField({ dataType: "number", defaultValue: 7 });
      expect(resolve(field, "bad_number")).toBe(7);
    });

    test("an uncoercible stored value with a null default returns undefined", () => {
      const field = makeField({ dataType: "number", defaultValue: null });
      expect(resolve(field, "bad_number")).toBeUndefined();
    });

    test("a default that cannot be coerced to the dataType resolves to undefined", () => {
      // The schema forbids a mismatched default, so this only occurs for unparsed input — the
      // resolver still keeps its contract: the result agrees with dataType or is undefined.
      const field = makeField({ dataType: "number", defaultValue: "not-a-number" });
      expect(resolve(field, "not-captured")).toBeUndefined();
    });
  });

  describe("non-scalar response data (shared map with question answers)", () => {
    test("a string[] answer under the storage key is treated as missing", () => {
      const field = makeField({ defaultValue: "fallback" });
      expect(resolve(field, "multi")).toBe("fallback");
    });

    test("a record answer under the storage key is treated as missing", () => {
      expect(resolve(makeField(), "matrix")).toBeUndefined();
    });
  });

  test("a mixed field/link/entry shape is unrepresentable at compile time", () => {
    // This pin is enforced by `tsc` (this package's tsconfig includes *.test.ts, and an unused
    // expect-error directive fails the build), NOT by vitest — no CI workflow currently runs
    // typecheck, so the pin bites on local and agent `pnpm typecheck` runs only.
    const acceptsRef = (ref: TEmbeddedValueRef): TEmbeddedValueRef => ref;
    const mixed = { field: makeField(), link: { storageKey: "plan" }, entry: countryEntry };

    // @ts-expect-error — the `?: never` exclusion props reject a ref that is both shapes at once,
    // so the resolver never has to pick a winner silently. Fails typecheck if the props are removed.
    acceptsRef(mixed);

    // The exclusion props must not tax the two legitimate shapes.
    expect(acceptsRef({ field: makeField(), link: { storageKey: "plan" } })).toBeTruthy();
    expect(acceptsRef({ entry: countryEntry })).toBeTruthy();
  });

  test("a degenerate ref carrying entry: undefined resolves through its field, not the entry branch", () => {
    // The discriminator is definedness, not key presence — a `"entry" in ref` check would route
    // this object into the entry branch and crash on `undefined.read`.
    const ref: TEmbeddedValueRef = { field: makeField(), link: { storageKey: "plan" }, entry: undefined };
    expect(resolveEmbeddedValue(ref, response)).toBe("premium");
  });
});

describe("coerceToEmbeddedDataType", () => {
  // The old switch had no arm for a type outside the enum and returned undefined; it must not throw.
  test.each(["unknown", "constructor", "toString", "__proto__", "hasOwnProperty"])(
    "coerces nothing for an unknown dataType %s",
    (dataType) => {
      expect(coerceToEmbeddedDataType("42", dataType as never)).toBeUndefined();
    }
  );

  describe("string", () => {
    test.each([
      ["hello", "hello"],
      ["", ""],
      [42, "42"],
      [true, "true"],
      [false, "false"],
    ])("coerces %p to %p", (input, expected) => {
      expect(coerceToEmbeddedDataType(input, "string")).toBe(expected);
    });

    test("coerces a Date to its ISO string", () => {
      expect(coerceToEmbeddedDataType(new Date("2026-08-01T09:00:00.000Z"), "string")).toBe(
        "2026-08-01T09:00:00.000Z"
      );
    });

    test.each([[["a", "b"]], [{ row1: "col1" }], [null], [undefined], [Number.NaN]])(
      "rejects %p",
      (input) => {
        expect(coerceToEmbeddedDataType(input, "string")).toBeUndefined();
      }
    );

    test("rejects an invalid Date instance instead of throwing on toISOString", () => {
      expect(coerceToEmbeddedDataType(new Date("banana"), "string")).toBeUndefined();
    });
  });

  describe("number", () => {
    test.each([
      [42, 42],
      [3.14, 3.14],
      ["42", 42],
      [" 7 ", 7],
      ["-1.5", -1.5],
      ["0", 0],
    ])("coerces %p to %p", (input, expected) => {
      expect(coerceToEmbeddedDataType(input, "number")).toBe(expected);
    });

    test.each<[unknown, string]>([
      ["", 'empty string — Number("") === 0 is an artifact, not data'],
      ["   ", "blank string"],
      ["abc", "non-numeric string"],
      ["25 seats", "partially numeric string — parseFloat would invent 25 where Number rejects"],
      [true, "boolean"],
      [Number.NaN, "NaN"],
      [Number.POSITIVE_INFINITY, "Infinity"],
      [new Date("2026-08-01"), "Date"],
      [["1"], "array"],
    ])("rejects %p (%s)", (input) => {
      expect(coerceToEmbeddedDataType(input, "number")).toBeUndefined();
    });
  });

  describe("boolean", () => {
    test.each([
      [true, true],
      [false, false],
      ["true", true],
      ["TRUE", true],
      [" False ", false],
    ])("coerces %p to %p", (input, expected) => {
      expect(coerceToEmbeddedDataType(input, "boolean")).toBe(expected);
    });

    test.each<[unknown, string]>([
      ["1", "numeric string — truthiness guessing is write-side ingest policy"],
      ["yes", "colloquial truthy string"],
      ["", "empty string"],
      [1, "number"],
      [0, "number"],
    ])("rejects %p (%s)", (input) => {
      expect(coerceToEmbeddedDataType(input, "boolean")).toBeUndefined();
    });
  });

  describe("date", () => {
    test("keeps an ISO date string as-is, not promoted to a midnight datetime", () => {
      expect(coerceToEmbeddedDataType("2026-08-06", "date")).toBe("2026-08-06");
    });

    test("keeps an ISO datetime string as-is", () => {
      expect(coerceToEmbeddedDataType("2026-08-06T10:30:00Z", "date")).toBe("2026-08-06T10:30:00Z");
    });

    test("coerces a Date instance to its ISO string", () => {
      expect(coerceToEmbeddedDataType(new Date("2026-08-06T10:30:00.000Z"), "date")).toBe(
        "2026-08-06T10:30:00.000Z"
      );
    });

    test("rejects an invalid Date instance", () => {
      expect(coerceToEmbeddedDataType(new Date("banana"), "date")).toBeUndefined();
    });

    test.each<[unknown, string]>([
      ["banana", "non-date string"],
      ["42", "would year-parse via new Date, which is not a date the user stored"],
      ["2026-13-45", "impossible calendar date"],
      ["06.08.2026", "non-ISO format — write-side coercion (ENG-1845) normalizes formats"],
      [1_723_000_000_000, "epoch number"],
      [true, "boolean"],
    ])("rejects %p (%s)", (input) => {
      expect(coerceToEmbeddedDataType(input, "date")).toBeUndefined();
    });

    test("accepts exactly the strings ZEmbeddedData accepts as date defaults — the two rules must not drift", () => {
      // Both files declare the ISO rule privately on purpose (each owns its side); this corpus is
      // the pin that keeps them the same rule. If either side alone gains offset/local acceptance,
      // a stored default becomes unresolvable (or vice versa) and this goes red.
      const dateDefaultRow = (defaultValue: string) => ({
        id: "clx0000000000000000000e1",
        createdAt: new Date("2026-08-01T09:00:00.000Z"),
        updatedAt: new Date("2026-08-01T09:00:00.000Z"),
        key: null,
        name: "Signup date",
        description: null,
        source: "ingested",
        dataType: "date",
        defaultValue,
        locked: false,
        surveyId: "clx0000000000000000000s1",
        workspaceId: "clx0000000000000000000w1",
      });

      const corpus = [
        "2026-08-06",
        "2026-08-06T10:30:00Z",
        "2026-08-06T10:30:00.123Z",
        "2026-08-06T10:30:00+02:00",
        "2026-08-06T10:30:00",
        " 2026-08-06",
      ];

      for (const candidate of corpus) {
        const rowAccepts = ZEmbeddedData.safeParse(dateDefaultRow(candidate)).success;
        const readAccepts = coerceToEmbeddedDataType(candidate, "date") !== undefined;
        expect({ candidate, readAccepts }).toStrictEqual({ candidate, readAccepts: rowAccepts });
      }
    });
  });
});

/*
 * The shared redaction, tested directly. Both surfaces that apply `privacy: "redactQuery"` call this
 * one function — the projections below, and the "Anonymize responses" toggle at ingest
 * (`apps/web/lib/response/anonymize.ts`) — so the rule is pinned here rather than once per caller.
 */
describe("redactUrlQuery", () => {
  test("strips the query string and keeps origin + path", () => {
    expect(redactUrlQuery("https://example.com/pricing?token=secret&email=a@b.c")).toBe(
      "https://example.com/pricing"
    );
  });

  test("keeps a URL that has no query string byte-for-byte", () => {
    expect(redactUrlQuery("https://example.com/pricing")).toBe("https://example.com/pricing");
  });

  test("keeps the port and a non-default scheme, which are part of the origin", () => {
    expect(redactUrlQuery("http://localhost:3000/s/abc?x=1")).toBe("http://localhost:3000/s/abc");
  });

  // Pinned deliberately: the fragment is dropped as well. The OAuth implicit flow puts `access_token`
  // in the fragment, so keeping it under "Anonymize responses" would be the exact leak the toggle is
  // for. Changing this to preserve `#…` is a product decision, not a refactor.
  test("drops the fragment as well as the query", () => {
    expect(redactUrlQuery("https://example.com/app#access_token=secret")).toBe("https://example.com/app");
    expect(redactUrlQuery("https://example.com/app?a=1#/route")).toBe("https://example.com/app");
  });

  test("returns a malformed URL rather than throwing, and still cuts its query", () => {
    expect(() => redactUrlQuery("not a url at all")).not.toThrow();
    expect(redactUrlQuery("not a url at all")).toBe("not a url at all");
    // A relative path never parses as an absolute URL, but must not smuggle a token through.
    expect(redactUrlQuery("/checkout?session=secret")).toBe("/checkout");
  });

  test("does not concatenate the literal 'null' origin of a schemeless-host URL", () => {
    expect(redactUrlQuery("mailto:someone@example.com?subject=hi")).toBe("mailto:someone@example.com");
  });

  test("leaves an empty string alone", () => {
    expect(redactUrlQuery("")).toBe("");
  });
});
