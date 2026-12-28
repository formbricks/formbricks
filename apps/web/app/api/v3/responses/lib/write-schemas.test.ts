import { describe, expect, test, vi } from "vitest";
import { MAX_RESPONSE_DATA_KEYS } from "@formbricks/types/responses";
import {
  V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS,
  ZV3BatchSetResponsesOutcomeBody,
  ZV3BatchSetResponsesOutcomeQuery,
  ZV3CreateResponseBody,
  ZV3PatchResponseBody,
} from "./schemas";

vi.mock("server-only", () => ({}));

const SURVEY_ID = "clsv000000000000000000001";
const create = (over: Record<string, unknown> = {}) =>
  ZV3CreateResponseBody.safeParse({ surveyId: SURVEY_ID, finished: false, data: {}, ...over });

describe("ZV3CreateResponseBody", () => {
  test("the three required fields are enough", () => {
    expect(create().success).toBe(true);
  });

  test.each(["surveyId", "finished", "data"])("%s is required", (field) => {
    const body: Record<string, unknown> = { surveyId: SURVEY_ID, finished: false, data: {} };
    delete body[field];

    expect(ZV3CreateResponseBody.safeParse(body).success).toBe(false);
  });

  /** The contract's `uniqueItems`. Duplicates would make the applied set unreconcilable with what was sent. */
  test("duplicate tag ids are refused", () => {
    const dup = "cltg000000000000000000001";

    expect(create({ tags: [dup, dup] }).success).toBe(false);
    expect(create({ tags: [dup] }).success).toBe(true);
  });

  test.each([
    ["a string answer", "text"],
    ["a number answer", 7],
    ["a multi-select answer", ["a", "b"]],
    ["a matrix answer", { row: "agree" }],
  ])("data accepts %s", (_label, value) => {
    expect(create({ data: { q1: value } }).success).toBe(true);
  });

  // ENG-1652 cardinality caps. Nothing bounded these before: a single request inside the 2 MB body
  // limit could store an array of tens of thousands of entries, and every later reader pays per
  // entry — the serializer, export columns, and the "Other" filter's positional probe, whose window
  // is sized from the survey's choice count rather than from the stored array (ENG-3161).
  test("a multi-select answer is capped at 1000 entries", () => {
    const entries = (count: number) => Array.from({ length: count }, (_unused, i) => `c${i}`);

    expect(create({ data: { q1: entries(1_000) } }).success).toBe(true);
    expect(create({ data: { q1: entries(1_001) } }).success).toBe(false);
  });

  test("a matrix answer is capped at 1000 rows", () => {
    const rows = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_unused, i) => [`r${i}`, "agree"]));

    expect(create({ data: { q1: rows(1_000) } }).success).toBe(true);
    expect(create({ data: { q1: rows(1_001) } }).success).toBe(false);
  });

  test("a response is capped at the answered-field limit", () => {
    const fields = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_unused, i) => [`q${i}`, "text"]));

    expect(create({ data: fields(MAX_RESPONSE_DATA_KEYS) }).success).toBe(true);
    expect(create({ data: fields(MAX_RESPONSE_DATA_KEYS + 1) }).success).toBe(false);
  });

  // Every oversized matrix is checked before parsing, and the first one is the one issue reported.
  test("several oversized matrices are refused with one issue, at the first", () => {
    const rows = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_unused, i) => [`r${i}`, "c"]));
    const result = create({ data: { a: rows(1_001), b: rows(1_001), c: rows(1_001) } });

    expect(result.success ? [] : result.error.issues).toEqual([
      expect.objectContaining({ code: "custom", path: ["data", "a"] }),
    ]);
  });

  // The key cap runs before Zod reads a value, so bad values past it add no issues of their own.
  test.each([
    ["data", { q: { nested: 1 } }],
    ["embeddedData", ["not a scalar"]],
    ["ttc", "not a number"],
  ])("%s past the key cap is refused in a single issue, whatever its values hold", (field, value) => {
    const map = Object.fromEntries(Array.from({ length: 100_000 }, (_unused, i) => [`k${i}`, value]));
    const result = create({ [field]: map });

    expect(result.success ? [] : result.error.issues).toHaveLength(1);
  });

  test("a matrix past its row cap is refused in a single issue, whatever its rows hold", () => {
    const rows = Object.fromEntries(Array.from({ length: 100_000 }, (_unused, i) => [`r${i}`, 1]));
    const result = create({ data: { matrix: rows } });
    const issues = result.success ? [] : result.error.issues;

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "custom", path: ["data", "matrix"] });
  });

  // Each answer's shape is checked before parsing too, so a map full of wrong values is one issue, not
  // one per value or per matrix row.
  test.each([
    ["data", { row: 1 }],
    ["data", [1, 2, 3]],
    ["data", true],
    ["embeddedData", ["not a scalar"]],
    ["ttc", "not a number"],
  ])("%s full of wrong values (%j) is refused in a single issue, at the first", (field, value) => {
    const count = field === "embeddedData" ? V3_RESPONSE_MAX_EMBEDDED_DATA_KEYS : MAX_RESPONSE_DATA_KEYS;
    const map = Object.fromEntries(Array.from({ length: count }, (_unused, i) => [`k${i}`, value]));
    const result = create({ [field]: map });

    expect(result.success ? [] : result.error.issues).toEqual([
      expect.objectContaining({ code: "custom", path: [field, "k0"] }),
    ]);
  });

  test("data refuses a shape no element can store", () => {
    expect(create({ data: { q1: { nested: { deep: 1 } } } }).success).toBe(false);
  });

  test.each([
    ["a string", "enterprise"],
    ["a number", 42],
    ["a boolean", true],
    ["null, which clears", null],
  ])("embeddedData accepts %s", (_label, value) => {
    expect(create({ embeddedData: { plan: value } }).success).toBe(true);
  });

  test("embeddedData refuses an array", () => {
    expect(create({ embeddedData: { plan: ["a"] } }).success).toBe(false);
  });

  /** Server-owned and never writable, whatever the caller intends by sending them. */
  test.each(["createdAt", "updatedAt", "userId", "contactAttributes", "variables"])(
    "%s is rejected rather than ignored",
    (field) => {
      expect(create({ [field]: "x" }).success).toBe(false);
    }
  );

  test.each(["country", "latitude", "longitude", "userAgent", "ipAddress", "utmSource", "pagePath"])(
    "meta.%s is rejected — the route derives it, so a supplied value would be fiction",
    (field) => {
      expect(create({ meta: { [field]: "x" } }).success).toBe(false);
    }
  );

  test("meta accepts the three the contract admits", () => {
    expect(
      create({ meta: { source: "zendesk", url: "https://x.test/t/1", action: "clicked" } }).success
    ).toBe(true);
  });

  /**
   * Bounded for two concrete reasons, both of which turn a caller mistake into a 500 otherwise: an
   * empty string skips the truthiness-gated uniqueness pre-check and is still written, and an
   * oversize one overflows the (surveyId, singleUseId) btree entry, raising a Postgres 54000 that is
   * not a P2002.
   */
  test("an empty singleUseId is refused rather than written", () => {
    expect(create({ singleUseId: "" }).success).toBe(false);
  });

  test("an oversize singleUseId is refused before it can reach the index", () => {
    expect(create({ singleUseId: "x".repeat(256) }).success).toBe(false);
    expect(create({ singleUseId: "x".repeat(255) }).success).toBe(true);
  });

  test("both shapes a real single-use link carries still fit", () => {
    // A plaintext cuid2, and an encrypted one at roughly a hundred characters.
    expect(create({ singleUseId: "clsu1234567890123456789012" }).success).toBe(true);
    expect(create({ singleUseId: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6:" + "f".repeat(64) }).success).toBe(true);
  });

  /** Clamped server-side rather than rejected, so only a non-number fails here. */
  test("ttc takes any number, including one past the clamp", () => {
    expect(create({ ttc: { q1: 999_999_999 } }).success).toBe(true);
    expect(create({ ttc: { q1: "fast" } }).success).toBe(false);
  });
});

describe("ZV3PatchResponseBody", () => {
  // The patch body reuses the create body's capped `data` schema, so the caps must come with it — a
  // separate schema here would be the obvious way to lose them.
  test("inherits the create body's data caps", () => {
    const wide = Object.fromEntries(
      Array.from({ length: MAX_RESPONSE_DATA_KEYS + 1 }, (_unused, i) => [`q${i}`, "text"])
    );

    expect(ZV3PatchResponseBody.safeParse({ data: wide }).success).toBe(false);
    expect(
      ZV3PatchResponseBody.safeParse({ data: { q1: Array.from({ length: 1_001 }, () => "c") } }).success
    ).toBe(false);
  });

  test("an empty body is refused — a caller sending nothing has a bug", () => {
    expect(ZV3PatchResponseBody.safeParse({}).success).toBe(false);
  });

  test.each(["finished", "endingId", "language", "data", "embeddedData", "tags"])(
    "%s alone is a valid patch",
    (field) => {
      const value = { finished: true, endingId: null, language: null, data: {}, embeddedData: {}, tags: [] }[
        field as "finished"
      ];

      expect(ZV3PatchResponseBody.safeParse({ [field]: value }).success).toBe(true);
    }
  );

  /** Timing and submission context describe the original event, so they are set once and not revised. */
  test.each(["meta", "ttc", "surveyId", "contactId", "displayId", "singleUseId", "createdAt"])(
    "%s is create-only and rejected on patch",
    (field) => {
      expect(ZV3PatchResponseBody.safeParse({ finished: true, [field]: "x" }).success).toBe(false);
    }
  );

  describe("outcome", () => {
    test.each(["lowQuality", null])("%s is a valid patch on its own — null restores", (outcome) => {
      expect(ZV3PatchResponseBody.safeParse({ outcome }).success).toBe(true);
    });

    test.each(["spam", "", "LowQuality", 1, true])("%j is not an outcome", (outcome) => {
      expect(ZV3PatchResponseBody.safeParse({ outcome }).success).toBe(false);
    });
  });

  /** Unlike create: a patch applies tags as a set, so a repeat is redundant rather than ambiguous. */
  test("repeated tag ids are accepted on patch", () => {
    const dup = "cltg000000000000000000001";

    expect(ZV3PatchResponseBody.safeParse({ tags: [dup, dup] }).success).toBe(true);
  });
});

describe("ZV3BatchSetResponsesOutcomeBody", () => {
  const ID_A = "clrsaaaaaaaaaaaaaaaaaaaa";
  const parse = (body: unknown) => ZV3BatchSetResponsesOutcomeBody.safeParse(body);

  test.each(["lowQuality", null])("accepts ids with outcome %s", (outcome) => {
    expect(parse({ ids: [ID_A], outcome }).success).toBe(true);
  });

  test("outcome is required: omitting it must not read as a restore", () => {
    expect(parse({ ids: [ID_A] }).success).toBe(false);
  });

  test.each([
    ["an empty ids array", { ids: [], outcome: null }],
    [
      "more than 100 ids",
      {
        ids: Array.from({ length: 101 }, (_unused, i) => `clrs${String(i).padStart(20, "a")}`),
        outcome: null,
      },
    ],
    ["duplicate ids", { ids: [ID_A, ID_A], outcome: "lowQuality" }],
    ["an unknown outcome", { ids: [ID_A], outcome: "spam" }],
    ["an unsupported field", { ids: [ID_A], outcome: null, finished: true }],
  ])("rejects %s", (_label, body) => {
    expect(parse(body).success).toBe(false);
  });

  test("the scope is a required workspaceId query, closed", () => {
    expect(ZV3BatchSetResponsesOutcomeQuery.safeParse({}).success).toBe(false);
    expect(
      ZV3BatchSetResponsesOutcomeQuery.safeParse({ workspaceId: "clsww11111111111111111111", extra: "x" })
        .success
    ).toBe(false);
    expect(
      ZV3BatchSetResponsesOutcomeQuery.safeParse({ workspaceId: "clsww11111111111111111111" }).success
    ).toBe(true);
  });
});
