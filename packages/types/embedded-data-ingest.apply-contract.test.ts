import { describe, expect, test } from "vitest";
import type { TEmbeddedDataType } from "./embedded-data";
import {
  MAX_INGESTED_VALUE_BYTES,
  applyIngestContract,
  mergeIngestFlags,
  normalizeIngestedValue,
} from "./embedded-data-ingest";
import { type TLinkedEmbeddedField } from "./embedded-data-resolver";

const ingestedField = ({
  storageKey,
  dataType = "string",
  locked = false,
}: {
  storageKey: string;
  dataType?: TEmbeddedDataType;
  locked?: boolean;
}): TLinkedEmbeddedField => ({
  field: { key: null, name: storageKey, source: "ingested", dataType, defaultValue: null, locked },
  link: { storageKey },
});

const computedField = (storageKey: string): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name: storageKey,
    source: "computed",
    dataType: "string",
    defaultValue: null,
    locked: false,
  },
  link: { storageKey },
});

describe("applyIngestContract", () => {
  test("stores a declared value under its declared key", () => {
    const result = applyIngestContract({
      incoming: { plan: "gold", seats: "12" },
      ingestedFields: [
        ingestedField({ storageKey: "plan" }),
        ingestedField({ storageKey: "seats", dataType: "number" }),
      ],
      elementIds: [],
    });

    expect(result.data).toEqual({ plan: "gold", seats: 12 });
    expect(result.flags).toEqual([]);
    expect(result.dropped).toEqual([]);
  });

  test("drops a key no ingested field declares", () => {
    const result = applyIngestContract({
      incoming: { plan: "gold", rogue: "x" },
      ingestedFields: [ingestedField({ storageKey: "plan" })],
      elementIds: [],
    });

    expect(result.data).toEqual({ plan: "gold" });
    expect(result.dropped).toEqual([{ key: "rogue", reason: "unknown_key" }]);
  });

  test("only ingested fields are settable: computed keys are dropped", () => {
    const result = applyIngestContract({
      incoming: { score: "999" },
      ingestedFields: [computedField("score")],
      elementIds: [],
    });

    expect(result.data).toEqual({});
    expect(result.dropped).toEqual([{ key: "score", reason: "unknown_key" }]);
  });

  test("a locked field ignores external writes", () => {
    const result = applyIngestContract({
      incoming: { plan: "gold" },
      ingestedFields: [ingestedField({ storageKey: "plan", locked: true })],
      elementIds: [],
    });

    // Nothing stored, and no default written either — `resolveEmbeddedValue` owns that fallback.
    expect(result.data).toEqual({});
    expect(result.dropped).toEqual([{ key: "plan", reason: "locked_field" }]);
  });

  test("nothing is written for a field nothing arrived for", () => {
    const result = applyIngestContract({
      incoming: {},
      ingestedFields: [ingestedField({ storageKey: "plan" })],
      elementIds: [],
    });

    expect(result.data).toEqual({});
    expect(Object.keys(result.data)).toEqual([]);
  });

  test("stores a bad value raw, flags it, and keeps going", () => {
    const result = applyIngestContract({
      incoming: { seats: "many", plan: "gold" },
      ingestedFields: [
        ingestedField({ storageKey: "seats", dataType: "number" }),
        ingestedField({ storageKey: "plan" }),
      ],
      elementIds: [],
    });

    expect(result.data).toEqual({ seats: "many", plan: "gold" });
    expect(result.flags).toEqual([{ key: "seats", reason: "coercion_failed" }]);
    expect(result.dropped).toEqual([]);
  });

  test("drops a non-scalar under a declared key", () => {
    const result = applyIngestContract({
      incoming: { plan: ["gold", "silver"] },
      ingestedFields: [ingestedField({ storageKey: "plan" })],
      elementIds: [],
    });

    expect(result.data).toEqual({});
    expect(result.dropped).toEqual([{ key: "plan", reason: "unsupported_value" }]);
  });

  test("stores a __proto__ storage key instead of losing it to the prototype setter", () => {
    // `isLegacyIdCharset` admits `__proto__`, deliberately, so a migrated legacy name keeps loading.
    // On a plain `{}` accumulator the assignment hits `Object.prototype`'s setter and evaporates: no
    // stored value, no drop, no flag — the one outcome this module says cannot happen.
    const result = applyIngestContract({
      incoming: { ["__proto__"]: "gold", plan: "silver" },
      ingestedFields: [ingestedField({ storageKey: "__proto__" }), ingestedField({ storageKey: "plan" })],
      elementIds: [],
    });

    expect(Object.keys(result.data)).toEqual(["__proto__", "plan"]);
    expect(Object.prototype.hasOwnProperty.call(result.data, "__proto__")).toBe(true);
    expect(result.data["__proto__" as keyof typeof result.data]).toBe("gold");
    expect(result.dropped).toEqual([]);
    // Nothing leaked onto the real prototype, and the value survives the JSON column round trip.
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(result.data))).toEqual({ ["__proto__"]: "gold", plan: "silver" });
  });

  test("passes a __proto__ question answer through instead of dropping it", () => {
    const result = applyIngestContract({
      incoming: { ["__proto__"]: "answer" },
      ingestedFields: [],
      elementIds: ["__proto__"],
    });

    expect(Object.keys(result.data)).toEqual(["__proto__"]);
    expect(result.dropped).toEqual([]);
  });

  describe("case matching", () => {
    test("fills a declared field from a differently cased key, storing it under the declared spelling", () => {
      const result = applyIngestContract({
        incoming: { customerref: "abc" },
        ingestedFields: [ingestedField({ storageKey: "CustomerRef" })],
        elementIds: [],
      });

      expect(result.data).toEqual({ CustomerRef: "abc" });
      expect(result.dropped).toEqual([]);
    });

    test("an exact match beats a case-insensitive one whatever order the bag arrived in", () => {
      const fields = [ingestedField({ storageKey: "plan" })];

      expect(
        applyIngestContract({ incoming: { Plan: "a", plan: "b" }, ingestedFields: fields, elementIds: [] })
          .data
      ).toEqual({ plan: "b" });
      expect(
        applyIngestContract({ incoming: { plan: "b", Plan: "a" }, ingestedFields: fields, elementIds: [] })
          .data
      ).toEqual({ plan: "b" });
    });

    test("reports a drop under the declared spelling, not the one that arrived", () => {
      const result = applyIngestContract({
        incoming: { plan: "gold", seats: { nested: true } },
        ingestedFields: [
          ingestedField({ storageKey: "Plan", locked: true }),
          ingestedField({ storageKey: "Seats" }),
        ],
        elementIds: [],
      });

      // Grepping either field's declared name has to find its drop, whatever case the caller used.
      expect(result.data).toEqual({});
      expect(result.dropped).toEqual([
        { key: "Plan", reason: "locked_field" },
        { key: "Seats", reason: "unsupported_value" },
      ]);
    });

    test("keys a flag and a drop the same way, so the two lists join by key", () => {
      const result = applyIngestContract({
        incoming: { seats: "many", plan: "gold" },
        ingestedFields: [
          ingestedField({ storageKey: "Seats", dataType: "number" }),
          ingestedField({ storageKey: "Plan", locked: true }),
        ],
        elementIds: [],
      });

      expect(result.flags.map(({ key }) => key)).toEqual(["Seats"]);
      expect(result.dropped.map(({ key }) => key)).toEqual(["Plan"]);
      // Both name the declared field, so a consumer grouping by key sees one entry per field.
      expect(Object.keys(result.data)).toEqual(["Seats"]);
    });

    test("one key fills two fields that differ only by case, as the shipped URL reader does", () => {
      const result = applyIngestContract({
        incoming: { PLAN: "gold" },
        ingestedFields: [ingestedField({ storageKey: "plan" }), ingestedField({ storageKey: "Plan" })],
        elementIds: [],
      });

      expect(result.data).toEqual({ plan: "gold", Plan: "gold" });
      expect(result.dropped).toEqual([]);
    });
  });

  describe("element id collisions", () => {
    test("passes a question answer through untouched, without coercing or dropping it", () => {
      const result = applyIngestContract({
        incoming: { q1: "42", q2: ["a", "b"], q3: { row: "column" } },
        ingestedFields: [ingestedField({ storageKey: "plan", dataType: "number" })],
        elementIds: ["q1", "q2", "q3"],
      });

      expect(result.data).toEqual({ q1: "42", q2: ["a", "b"], q3: { row: "column" } });
      expect(result.dropped).toEqual([]);
    });

    test("reports a question answer whose shape cannot be stored, rather than swallowing it", () => {
      const result = applyIngestContract({
        incoming: { q1: "answer", q2: { nested: { deep: 1 } }, q3: new Date() },
        ingestedFields: [],
        elementIds: ["q1", "q2", "q3"],
      });

      expect(result.data).toEqual({ q1: "answer" });
      expect(result.dropped).toEqual([
        { key: "q2", reason: "unsupported_value" },
        { key: "q3", reason: "unsupported_value" },
      ]);
    });

    test("never rewrites the answer address, even when a field declares it", () => {
      const result = applyIngestContract({
        incoming: { q1: "answer" },
        ingestedFields: [ingestedField({ storageKey: "q1", dataType: "number" })],
        elementIds: ["q1"],
      });

      expect(result.data).toEqual({ q1: "answer" });
      expect(result.dropped).toEqual([{ key: "q1", reason: "element_id_collision" }]);
    });

    test("a question answer is never rerouted onto a field that matches it only by case", () => {
      const result = applyIngestContract({
        incoming: { plan: "answer" },
        ingestedFields: [ingestedField({ storageKey: "Plan" })],
        elementIds: ["plan"],
      });

      expect(result.data).toEqual({ plan: "answer" });
      expect(result.dropped).toEqual([]);
    });
  });

  describe("size limits", () => {
    test("truncates an oversize value and flags it", () => {
      const oversize = "a".repeat(MAX_INGESTED_VALUE_BYTES + 100);
      const result = applyIngestContract({
        incoming: { note: oversize },
        ingestedFields: [ingestedField({ storageKey: "note" })],
        elementIds: [],
      });

      expect(result.data.note).toHaveLength(MAX_INGESTED_VALUE_BYTES);
      expect(result.flags).toEqual([{ key: "note", reason: "truncated" }]);
    });

    test("measures UTF-8 bytes, not code units, and cuts on a code-point boundary", () => {
      // "😀" is 4 UTF-8 bytes and 2 UTF-16 units. The one-byte prefix leaves a budget that is not a
      // multiple of 4, so the cut lands inside an emoji and has to stop short of it.
      const value = `a${"😀".repeat(MAX_INGESTED_VALUE_BYTES)}`; // ~4× the budget in bytes
      const result = applyIngestContract({
        incoming: { note: value },
        ingestedFields: [ingestedField({ storageKey: "note" })],
        elementIds: [],
      });

      const stored = result.data.note as string;
      expect(new TextEncoder().encode(stored).length).toBeLessThanOrEqual(MAX_INGESTED_VALUE_BYTES);
      expect(stored).toBe(`a${"😀".repeat(Math.floor((MAX_INGESTED_VALUE_BYTES - 1) / 4))}`);
      // No lone surrogate survived the cut.
      expect(stored).not.toMatch(/\p{Surrogate}/u);
      expect(result.flags).toEqual([{ key: "note", reason: "truncated" }]);
    });

    test("flags an oversize value without cutting it when the caller is not the writer", () => {
      // The renderer's case. It has to warn, but it must not hand the queue a value that already
      // fits — the server's re-run is what produces the persisted flags, and a cut value is
      // indistinguishable from a complete one.
      const oversize = "a".repeat(MAX_INGESTED_VALUE_BYTES + 100);
      const result = applyIngestContract({
        incoming: { note: oversize },
        ingestedFields: [ingestedField({ storageKey: "note" })],
        elementIds: [],
        enforceSizeLimit: false,
      });

      expect(result.data.note).toBe(oversize);
      expect(result.flags).toEqual([{ key: "note", reason: "truncated" }]);
    });

    test("carries the truncated verdict across the renderer-then-server round trip", () => {
      // The regression this guards: the renderer runs the contract, its output is what the queue
      // sends, and the server re-runs the contract over that output. If the renderer cuts, the
      // server sees a value that fits and records nothing.
      const fields = [ingestedField({ storageKey: "note" })];
      const client = applyIngestContract({
        incoming: { note: "a".repeat(MAX_INGESTED_VALUE_BYTES + 500) },
        ingestedFields: fields,
        elementIds: [],
        enforceSizeLimit: false,
      });
      const server = applyIngestContract({ incoming: client.data, ingestedFields: fields, elementIds: [] });

      // The server's flags are the persisted ones, so this is the assertion that matters.
      expect(server.flags).toEqual([{ key: "note", reason: "truncated" }]);
      expect(server.data.note).toHaveLength(MAX_INGESTED_VALUE_BYTES);
    });

    test("leaves a value that exactly fits alone", () => {
      const exact = "a".repeat(MAX_INGESTED_VALUE_BYTES);
      const result = applyIngestContract({
        incoming: { note: exact },
        ingestedFields: [ingestedField({ storageKey: "note" })],
        elementIds: [],
      });

      expect(result.data.note).toBe(exact);
      expect(result.flags).toEqual([]);
    });

    test("flags both reasons for an oversize value of the wrong type", () => {
      const oversize = "a".repeat(MAX_INGESTED_VALUE_BYTES + 1);
      const result = applyIngestContract({
        incoming: { seats: oversize },
        ingestedFields: [ingestedField({ storageKey: "seats", dataType: "number" })],
        elementIds: [],
      });

      expect(result.flags).toEqual([
        { key: "seats", reason: "coercion_failed" },
        { key: "seats", reason: "truncated" },
      ]);
    });
  });

  test("an empty allow-list drops everything, so a survey select that omits the join ingests nothing", () => {
    const result = applyIngestContract({
      incoming: { plan: "gold" },
      ingestedFields: [],
      elementIds: [],
    });

    expect(result.data).toEqual({});
    expect(result.dropped).toEqual([{ key: "plan", reason: "unknown_key" }]);
  });

  test("running the contract over its own output changes nothing", () => {
    const fields = [
      ingestedField({ storageKey: "plan" }),
      ingestedField({ storageKey: "seats", dataType: "number" }),
      ingestedField({ storageKey: "trial", dataType: "boolean" }),
      ingestedField({ storageKey: "signedUpAt", dataType: "date" }),
    ];
    const first = applyIngestContract({
      incoming: { plan: "gold", seats: "12", trial: "yes", signedUpAt: "2026-08-06T10:30:00+02:00", q1: "a" },
      ingestedFields: fields,
      elementIds: ["q1"],
    });

    const second = applyIngestContract({ incoming: first.data, ingestedFields: fields, elementIds: ["q1"] });

    expect(second.data).toEqual(first.data);
    expect(second.flags).toEqual([]);
    expect(second.dropped).toEqual([]);
  });
});

describe("mergeIngestFlags", () => {
  test("replaces the flags of every key the payload rewrote", () => {
    const merged = mergeIngestFlags([{ key: "seats", reason: "coercion_failed" }], {
      data: { seats: 12 },
      flags: [],
    });

    expect(merged).toEqual([]);
  });

  test("keeps the flags of keys the payload did not touch", () => {
    const merged = mergeIngestFlags([{ key: "seats", reason: "coercion_failed" }], {
      data: { plan: "gold" },
      flags: [{ key: "plan", reason: "truncated" }],
    });

    expect(merged).toEqual([
      { key: "seats", reason: "coercion_failed" },
      { key: "plan", reason: "truncated" },
    ]);
  });

  test("keeps a flag whose key was dropped this round, since its stored value is unchanged", () => {
    const merged = mergeIngestFlags([{ key: "plan", reason: "coercion_failed" }], {
      data: {},
      flags: [],
    });

    expect(merged).toEqual([{ key: "plan", reason: "coercion_failed" }]);
  });
});

describe("normalizeIngestedValue with a data type the schema doesn't know", () => {
  test("stores the value verbatim and flags it, as a failed coercion", () => {
    expect(normalizeIngestedValue("gold", "colour" as TEmbeddedDataType)).toEqual({
      value: "gold",
      flag: "coercion_failed",
    });
  });
});
