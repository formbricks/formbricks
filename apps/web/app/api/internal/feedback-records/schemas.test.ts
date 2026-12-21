import { describe, expect, test } from "vitest";
import { zBatchDeleteFeedbackRecordsBody } from "@formbricks/hub/schemas";
import { FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS } from "@/modules/ee/unify-feedback/lib/limits";
import { ZFeedbackRecordBatchDeleteBody } from "./schemas";

const ids = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `0197f5c8-9d3a-7b2e-8f41-${index.toString(16).padStart(12, "0")}`
  );

describe("ZFeedbackRecordBatchDeleteBody", () => {
  test("accepts 1 to the maximum number of unique ids", () => {
    expect(ZFeedbackRecordBatchDeleteBody.safeParse({ ids: ids(1) }).success).toBe(true);
    expect(
      ZFeedbackRecordBatchDeleteBody.safeParse({
        ids: ids(FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS),
      }).success
    ).toBe(true);
  });

  test("accepts the datasets the ids live in", () => {
    const body = { ids: ids(2), datasetIds: ["cldata1111111111111111111", "cldata2222222222222222222"] };

    expect(ZFeedbackRecordBatchDeleteBody.parse(body)).toEqual(body);
  });

  test("normalizes uppercase UUIDs to lowercase before uniqueness and forwarding", () => {
    const upper = "0197F5C8-9D3A-7B2E-8F41-2C6AD0E4B915";
    const parsed = ZFeedbackRecordBatchDeleteBody.safeParse({ ids: [upper] });

    expect(parsed.data?.ids).toEqual([upper.toLowerCase()]);
  });

  test.each([
    ["no ids", { ids: [] }],
    ["one above the cap", { ids: ids(FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS + 1) }],
    ["duplicate ids", { ids: [ids(1)[0], ids(1)[0]] }],
    [
      "case-variant duplicate ids",
      { ids: ["0197f5c8-9d3a-7b2e-8f41-2c6ad0e4b915", "0197F5C8-9D3A-7B2E-8F41-2C6AD0E4B915"] },
    ],
    ["a malformed id", { ids: ["not-a-uuid"] }],
    ["the nil UUID", { ids: ["00000000-0000-0000-0000-000000000000"] }],
    ["an unsupported field", { ids: ids(1), tenantId: "cldata1111111111111111111" }],
    ["an id longer than a UUID", { ids: [`${ids(1)[0]}${"0".repeat(64)}`] }],
    ["an empty dataset list", { ids: ids(1), datasetIds: [] }],
    [
      "duplicate dataset ids",
      { ids: ids(1), datasetIds: ["cldata1111111111111111111", "cldata1111111111111111111"] },
    ],
    ["a malformed dataset id", { ids: ids(1), datasetIds: ["not a dataset id"] }],
    ["an over-long dataset id", { ids: ids(1), datasetIds: ["a".repeat(1000)] }],
  ])("rejects %s", (_label, body) => {
    expect(ZFeedbackRecordBatchDeleteBody.safeParse(body).success).toBe(false);
  });

  test("caps a batch exactly where the Hub's batch-delete endpoint does", () => {
    const hubBody = (count: number) => ({ tenant_id: "cldata1111111111111111111", ids: ids(count) });

    expect(
      zBatchDeleteFeedbackRecordsBody.safeParse(hubBody(FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS)).success
    ).toBe(true);
    expect(
      zBatchDeleteFeedbackRecordsBody.safeParse(hubBody(FEEDBACK_RECORD_BATCH_DELETE_MAX_IDS + 1)).success
    ).toBe(false);
  });
});
