import {
  authentication,
  blockA,
  blockB,
  instance,
  requestId,
  resetOperationsMocks,
  serializedWithBlocks,
  survey,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { getAuthorizedV3Survey } from "../authorization";
import { patchV3Survey } from "../patch-entry";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import { serializeV3SurveyResource } from "../serializers";
import { setV3SurveyBlockOrderResponse } from "./operations";

describe("setV3SurveyBlockOrderResponse", () => {
  beforeEach(resetOperationsMocks);

  const call = (body: unknown, auditLog?: TV3AuditLog): Promise<Response> =>
    setV3SurveyBlockOrderResponse({
      surveyId: "survey_1",
      body,
      authentication,
      requestId,
      instance,
      auditLog,
    });

  test("authorizes the survey at readWrite before the order is applied", async () => {
    await call({ order: ["blk_b", "blk_a"] });

    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ surveyId: "survey_1", access: "readWrite" })
    );
  });

  test("applies a permutation", async () => {
    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(
      survey,
      { blocks: [blockB, blockA] },
      {
        requestId,
        organizationId: "org_1",
        precondition: { expectedUpdatedAt: survey.updatedAt },
        reportedVisibility: expect.anything(),
        // ENG-3282: the caller's visible-survey clause, for targeting references.
        visibleSurveyWhere: expect.any(Object),
        targetingActor: expect.any(Object),
        // ENG-3641: the write report the custom CSS warnings come back through.
        report: {},
        // The custom CSS budget's principal: this fixture's authentication names no user or key.
        customCssPrincipal: "api_key_1",
        actor: { type: "apiKey", id: "api_key_1" },
      }
    );
  });

  test("remaps a downstream blocks.<i> path onto the block's stored index", async () => {
    // Validation ran on the reordered array, where blk_a sits at index 1; GET shows it at blocks.0.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([{ name: "blocks.1.logic.0", reason: "bad" }])
    );

    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.0.logic.0" })]);
  });

  test("numbers a block named in the reason by its stored position, like the path", async () => {
    // ENG-7013: validation ran on [blk_b, blk_a]; blk_a at post-reorder index 1 is stored block 0.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyReferenceValidationError([
        {
          name: "blocks.1.logic",
          reason: "Conditional Logic: Cyclic logic detected in block 2 (A).",
        },
      ])
    );

    const response = await call({ order: ["blk_b", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic",
        reason: "Conditional Logic: Cyclic logic detected in block 1 (A).",
      }),
    ]);
  });

  test("refuses an oversized order with one issue, before touching the survey", async () => {
    const response = await call({ order: Array.from({ length: 5000 }, () => 0) });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "order" })]);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });

  test("skips the write when the order already matches, so updatedAt does not move", async () => {
    // A no-op write would bump updatedAt and invalidate every other caller's precondition, which
    // would make this endpoint's advertised idempotence false.
    const auditLog = {} as TV3AuditLog;

    const response = await call({ order: ["blk_a", "blk_b"] }, auditLog);

    expect(response.status).toBe(200);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({ oldObject: serializedWithBlocks, newObject: serializedWithBlocks });
  });

  test("refuses to reorder when the stored survey repeats a block id, instead of dropping one", async () => {
    // `reorderSurveyBlocks` keys by id, so a duplicate collapses and a permutation of the unique ids
    // passes — one block shorter, and validation never sees it because the result IS unique. Silent
    // loss of a block is the failure these endpoints exist to prevent.
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue({
      ...serializedWithBlocks,
      blocks: [blockA, { ...blockB, id: "blk_a" }, { id: "blk_c", name: "C", elements: [] }],
    });

    const response = await call({ order: ["blk_c", "blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.invalid_params[0]).toMatchObject({ name: "blocks.1.id", code: "duplicate_identifier" });
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("rejects a stale precondition even when the order would not change anything", async () => {
    // RFC 9110 evaluates the precondition before the method. Short-circuiting the no-op write first
    // would answer a caller whose view is out of date with 200, which reads as confirmation that
    // nothing moved — the precise false reassurance the precondition exists to prevent.
    const response = await call({
      order: ["blk_a", "blk_b"],
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("rejects an order that is not a permutation", async () => {
    const response = await call({ order: ["blk_a"] });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "order", code: "missing_required_field", missingId: "blk_b" }),
    ]);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("returns 400 when the body is malformed", async () => {
    const response = await call({ order: "not-an-array" });

    expect(response.status).toBe(400);
    expect(vi.mocked(getAuthorizedV3Survey)).not.toHaveBeenCalled();
  });
});
