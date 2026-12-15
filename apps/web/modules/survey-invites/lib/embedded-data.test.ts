import { describe, expect, test } from "vitest";
import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { type TSurveyInviteEmbeddedValue, planSurveyInviteEmbeddedData } from "./embedded-data";
import { SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES } from "./limits";

/**
 * An invite's Embedded Data checked against its survey's fields and merged over what it stores (spec 5.2,
 * "Embedded Data"): matched by name like the responses API, and refused where the invite's value would
 * never reach the response.
 */

const field = (
  name: string,
  over: {
    source?: "ingested" | "computed" | "reserved";
    dataType?: TEmbeddedDataType;
    locked?: boolean;
    storageKey?: string;
  } = {}
): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: over.source ?? "ingested",
    dataType: over.dataType ?? "string",
    defaultValue: null,
    locked: over.locked ?? false,
  },
  link: { storageKey: over.storageKey ?? name },
});

const plan = (
  embeddedFields: TLinkedEmbeddedField[],
  incoming: Record<string, TSurveyInviteEmbeddedValue | null>,
  {
    stored,
    elementIds = [],
  }: { stored?: Record<string, TSurveyInviteEmbeddedValue>; elementIds?: string[] } = {}
) =>
  planSurveyInviteEmbeddedData({
    embeddedFields,
    elementIds: new Set(elementIds),
    incoming,
    stored,
    path: "invites[3].embeddedData",
  });

describe("planSurveyInviteEmbeddedData", () => {
  test("stores a value under the field's declared name, matched case-insensitively, over what is stored", () => {
    const result = plan(
      [field("Plan"), field("seats", { dataType: "number" })],
      { plan: "pro" },
      {
        stored: { seats: 3 },
      }
    );

    expect(result).toEqual({ values: { Plan: "pro", seats: 3 }, changedFields: ["Plan"], issues: [] });
  });

  test("removes a stored field sent as null", () => {
    const result = plan(
      [field("plan"), field("seats")],
      { plan: null },
      { stored: { plan: "pro", seats: 3 } }
    );

    expect(result.values).toEqual({ seats: 3 });
    expect(result.changedFields).toEqual(["plan"]);
    expect(result.issues).toEqual([]);
  });

  test("keeps a stored value whose field was removed from the survey, and never refuses it", () => {
    const result = plan([field("plan")], { plan: "pro" }, { stored: { removedSince: "kept" } });

    expect(result.values).toEqual({ plan: "pro", removedSince: "kept" });
    expect(result.issues).toEqual([]);
  });

  test("refuses a name that is no field of the survey, prefixed with the path", () => {
    const { issues } = plan([field("plan")], { unknown: "x" });

    expect(issues).toEqual([
      expect.objectContaining({ name: "invites[3].embeddedData.unknown", code: "unsupported_field" }),
    ]);
  });

  test("refuses auto-captured context by name, saying the respondent's visit provides it", () => {
    const { issues } = plan([field("plan")], { url: "https://example.com" });

    expect(issues).toHaveLength(1);
    expect(issues[0].name).toBe("invites[3].embeddedData.url");
    expect(issues[0].reason).toContain("an invite can't hold it");
  });

  test("refuses a name two fields of the survey answer to", () => {
    const { issues, values } = plan([field("Plan"), field("plan", { storageKey: "plan2" })], { plan: "pro" });

    expect(issues).toHaveLength(1);
    expect(issues[0].name).toBe("invites[3].embeddedData.plan");
    expect(values).toEqual({});
  });

  test("refuses a second name for a field already set in the same payload", () => {
    const { issues, values } = plan([field("Plan")], { Plan: "pro", plan: "free" });

    expect(issues).toEqual([
      expect.objectContaining({ name: "invites[3].embeddedData.plan", code: "duplicate_identifier" }),
    ]);
    expect(values).toEqual({ Plan: "pro" });
  });

  test.each([
    ["a field the survey's logic computes", field("score", { source: "computed" }), "computed"],
    ["a locked field", field("score", { locked: true }), "locked"],
    [
      "an auto-captured field declared on the survey",
      field("score", { source: "reserved" }),
      "auto-captured",
    ],
  ])("refuses %s, whose value would never reach the response", (_label, linked, reason) => {
    const { issues, values, changedFields } = plan([linked], { score: "1" });

    expect(issues).toEqual([expect.objectContaining({ code: "unsupported_field" })]);
    expect(issues[0].reason).toContain(reason);
    expect(values).toEqual({});
    expect(changedFields).toEqual([]);
  });

  test("refuses a field stored under an id a question owns", () => {
    const { issues } = plan([field("plan", { storageKey: "q1" })], { plan: "pro" }, { elementIds: ["q1"] });

    expect(issues).toEqual([expect.objectContaining({ code: "unsupported_field" })]);
    expect(issues[0].reason).toContain("a question already owns");
  });

  test("refuses a value the ingest contract can't store, but still lets null remove it", () => {
    const linked = field("plan");
    const refused = plan([linked], { plan: { nested: true } as unknown as string });
    const removed = plan([linked], { plan: null }, { stored: { plan: "pro" } });

    expect(refused.issues).toEqual([expect.objectContaining({ code: "unsupported_field" })]);
    expect(refused.issues[0].reason).toContain("can't be stored");
    expect(removed.issues).toEqual([]);
  });

  test("refuses Embedded Data over the size limit once merged, named by the path", () => {
    const half = "x".repeat(SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES / 2);
    const { issues } = plan([field("a"), field("b")], { b: half }, { stored: { a: half } });

    expect(issues).toEqual([
      expect.objectContaining({ name: "invites[3].embeddedData", code: "limit_exceeded" }),
    ]);
  });

  test("checks the size limit only once every name passed", () => {
    const big = "x".repeat(SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES);
    const { issues } = plan([field("a")], { unknown: "x" }, { stored: { a: big } });

    expect(issues.map((issue) => issue.code)).toEqual(["unsupported_field"]);
  });

  test("stores a field named __proto__ as a key, not on the prototype", () => {
    const { values, issues } = plan(
      [field("__proto__")],
      JSON.parse('{"__proto__":"x"}') as Record<string, string>
    );

    expect(issues).toEqual([]);
    expect(Object.keys(values)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(values)).toBe(Object.prototype);
  });
});
