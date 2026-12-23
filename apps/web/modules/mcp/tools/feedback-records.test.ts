import { authInfo, createToolServer, workspaceId } from "./__mocks__/feedback-records-setup";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  countV3FeedbackRecords,
  createV3FeedbackRecords,
  listV3FeedbackRecords,
} from "@/app/api/v3/feedbackRecords/lib/operations";
import { successListResponse, successResponse } from "@/app/api/v3/lib/response";
import { registerFeedbackRecordTools } from "./feedback-records";
import { type ToolCallEra, callToolOverHttp, errorText } from "./test-utils";

/**
 * The registered `inputSchema` is what the model is actually shown, and until now nothing executed it:
 * every test here calls handlers directly with already-shaped objects, so a schema that had silently
 * degraded — `.shape` coming back undefined and the SDK registering an empty object, which accepts
 * anything — would have gone unnoticed. These assertions run the real thing.
 */
describe("feedback-record tool input schemas", () => {
  // SDK v2 registers a schema instance rather than a raw shape, so this returns the ZodObject itself and
  // the field-level assertions below read through `.shape`.
  const schemaOf = (tool: string) => {
    const { tools } = createToolServer();
    return tools.get(tool)!.config.inputSchema as z.ZodObject<Record<string, z.ZodType>>;
  };
  const shapeOf = (tool: string) => schemaOf(tool).shape;

  test("exposes every filter the Hub accepts on list_feedback_records, plus the fields projection", () => {
    const shape = shapeOf("list_feedback_records");

    expect(Object.keys(shape).sort()).toEqual([
      "created_since",
      "created_until",
      "cursor",
      "datasetId",
      "emotions",
      "field_group_id",
      "field_id",
      "field_type",
      "fields",
      "has_emotions",
      "has_sentiment",
      "has_translation",
      "language",
      "limit",
      "order",
      "sentiment",
      "sentiment_score_max",
      "sentiment_score_min",
      "since",
      "sort",
      "source_id",
      "source_name",
      "source_type",
      "submission_id",
      "until",
      "updated_since",
      "updated_until",
      "user_id",
      "value_date_max",
      "value_date_min",
      "value_id",
      "value_number_max",
      "value_number_min",
      "workspaceId",
    ]);
  });

  test("omits ordering from count_feedback_records, which the Hub does not accept it on", () => {
    const shape = shapeOf("count_feedback_records");

    expect(shape).not.toHaveProperty("sort");
    expect(shape).not.toHaveProperty("order");
    expect(shape).not.toHaveProperty("limit");
    expect(shape).not.toHaveProperty("cursor");
    // ...but it does take the filters, so a count describes the set the equivalent list returns.
    expect(shape).toHaveProperty("sentiment");
    expect(shape).toHaveProperty("has_sentiment");
  });

  test("validates a multi-value filter and rejects an unknown one", () => {
    // The schema the model is handed has to accept the array form, or the OR-ing is unreachable in
    // practice no matter what the operations layer supports. No `.strict()` added here, deliberately:
    // the registered schema carries it now (ENG-2256), so the unknown-key rejection below is a property
    // of what the tool actually advertises rather than of this test's own construction.
    const schema = schemaOf("list_feedback_records");

    expect(schema.safeParse({ workspaceId, source_type: ["survey", "review"] }).success).toBe(true);
    expect(schema.safeParse({ workspaceId, source_type: "survey" }).success).toBe(true);
    expect(schema.safeParse({ workspaceId, has_sentiment: false }).success).toBe(true);
    expect(schema.safeParse({ workspaceId, sentiment: ["nope"] }).success).toBe(false);
    expect(schema.safeParse({ workspaceId, userId: "u1" }).success).toBe(false);
  });

  /**
   * `fields` is a projection, so a name no record carries must be an error: dropped, the caller would
   * get records without the key it asked for and read the absence as "not recorded". `id` is rejected
   * too, because it is always kept and listing it would suggest it can be dropped. An empty list is
   * rejected as well: it would read as "ids only", which is not a projection a caller can act on.
   */
  test("only accepts field names a record actually carries on the fields projection", () => {
    const schema = schemaOf("list_feedback_records");

    expect(
      schema.safeParse({ workspaceId, fields: ["field_label", "value_text", "sentiment"] }).success
    ).toBe(true);
    expect(schema.safeParse({ workspaceId, fields: ["value"] }).success).toBe(false);
    expect(schema.safeParse({ workspaceId, fields: ["id"] }).success).toBe(false);
    expect(schema.safeParse({ workspaceId, fields: [] }).success).toBe(false);
  });

  test("describes every argument, since the description is what the model reads", () => {
    const shape = shapeOf("list_feedback_records");

    for (const [name, field] of Object.entries(shape)) {
      expect(field.description, `${name} has no description`).toBeTruthy();
    }
  });
});

/**
 * ENG-2256's reported symptom, pinned end-to-end against the real SDK: `count_feedback_records` with the
 * pre-#8650 spelling `userId` (instead of `user_id`) had the unknown key stripped, so the query ran
 * unfiltered and returned the count for every record in the dataset while reporting success.
 *
 * Every test in the other `feedback-records*.test.ts` files calls the registered handler directly, which skips the SDK's
 * `validateToolInput` entirely — the exact reason that was invisible from our side of the boundary for as
 * long as it was. These go through a real `McpServer` and a real `tools/call`.
 *
 * What this does NOT prove: that the `.strict()` on `ZMcpCountFeedbackRecordsInput` is load-bearing. That
 * schema extends the already-`.strict()` `ZV3FeedbackRecordFilters` and Zod 4's `.extend()` carries
 * strictness over, so these pass either way — for the feedback-record tools the hole closes on the v2
 * migration alone (a schema instance instead of a raw `.shape`). The equivalent test in
 * `surveys.argument-validation.test.ts` covers a plain `z.object` schema, where removing `.strict()` does fail.
 */
describe("tool arguments are validated by the SDK (ENG-2256)", () => {
  const callTool = (name: string, args: Record<string, unknown>, era?: ToolCallEra) =>
    callToolOverHttp({ registerTools: registerFeedbackRecordTools, authInfo, name, args, era });

  test.each(["modern", "legacy"] as const)(
    "rejects a misspelled filter instead of running the query unfiltered (%s era)",
    async (era) => {
      // Mocked to a wrong-but-plausible answer on purpose: before ENG-2256 this is the number the agent
      // got back and reported as the count for one user.
      vi.mocked(countV3FeedbackRecords).mockResolvedValue(successResponse({ count: 9999 }) as never);

      const outcome = await callTool("count_feedback_records", { workspaceId, userId: "user_1" }, era);

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("userId");
      // The point of the fix: the operation is never reached, so there is no count to mistake for an
      // answer. Asserting the error alone would still pass if the query had run first.
      expect(countV3FeedbackRecords).not.toHaveBeenCalled();
    }
  );

  test("accepts the correct spelling and reaches the operation", async () => {
    vi.mocked(countV3FeedbackRecords).mockResolvedValue(successResponse({ count: 3 }) as never);

    const outcome = await callTool("count_feedback_records", { workspaceId, user_id: "user_1" });

    expect(outcome.result?.isError).toBeUndefined();
    expect(countV3FeedbackRecords).toHaveBeenCalled();
  });

  /**
   * The batch tool's records are array *elements*, so the outer `.strict()` says nothing about them. Found
   * while re-reviewing the nested-strictness fix: a misspelled `user_id` inside a record was dropped and
   * every record was created with no user attribution, reported as success — the ticket's own field, in the
   * one place a silent drop does the most damage.
   *
   * The record below is complete and valid on purpose. An earlier version of this test used an invalid
   * `field_type` and "passed" because the batch rejected *that* instead of the unknown key — a false
   * positive that hid the bug. Note also that a misspelled *required* value still trips the
   * field_type/value rule; only optional fields like `user_id` vanish quietly, which is why this asserts
   * on one of those.
   */
  const validRecord = {
    source_type: "survey",
    field_id: "q1",
    field_type: "text" as const,
    value_text: "it works",
  };

  test("rejects a misspelled key inside a batch record", async () => {
    const outcome = await callTool("create_feedback_records", {
      workspaceId,
      records: [{ ...validRecord, userId: "user_1" }],
    });

    expect(outcome.result?.isError).toBe(true);
    expect(errorText(outcome)).toContain("userId");
    expect(createV3FeedbackRecords).not.toHaveBeenCalled();
  });

  test("still accepts a valid batch record", async () => {
    vi.mocked(createV3FeedbackRecords).mockResolvedValue(
      successResponse({ data: [], meta: { failed: 0 } }) as never
    );

    const outcome = await callTool("create_feedback_records", {
      workspaceId,
      records: [{ ...validRecord, user_id: "user_1" }],
    });

    expect(outcome.result?.isError).toBeUndefined();
    expect(createV3FeedbackRecords).toHaveBeenCalled();
  });

  /**
   * ENG-7508's `fields` projection. A name no record carries must be refused at the surface: dropped, a
   * caller would read the missing key as "not recorded", which is a wrong answer rather than an error.
   */
  test.each(["modern", "legacy"] as const)(
    "rejects an unknown fields projection name (%s era)",
    async (era) => {
      const outcome = await callTool("list_feedback_records", { workspaceId, fields: ["bogus"] }, era);

      expect(outcome.result?.isError).toBe(true);
      expect(errorText(outcome)).toContain("fields");
      expect(listV3FeedbackRecords).not.toHaveBeenCalled();
    }
  );

  test("accepts a declared fields projection and keeps it out of the operation", async () => {
    vi.mocked(listV3FeedbackRecords).mockResolvedValue(
      successListResponse([], { limit: 20, nextCursor: null }, { requestId: "req_tool" })
    );

    const outcome = await callTool("list_feedback_records", { workspaceId, fields: ["value_text"] });

    expect(outcome.result?.isError).toBeUndefined();
    // The projection is MCP-local; the v3 list schema is strict and would answer 422 to a stray `fields`.
    expect(vi.mocked(listV3FeedbackRecords).mock.calls[0][0]).not.toHaveProperty("fields");
  });
});
