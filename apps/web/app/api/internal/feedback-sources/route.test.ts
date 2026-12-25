import {
  DATASET_ID,
  MAPPINGS,
  ORG_ID,
  SOURCE_ID,
  SURVEY_ID,
  USER_ID,
  WORKSPACE_ID,
  actor,
  create,
  formbricksSource,
  lastAudit,
  mocks,
  refuse,
  withoutRequestId,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import { SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE } from "@/lib/survey/visibility/outbound";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

describe("POST /api/internal/feedback-sources", () => {
  test("adds a Formbricks source, credited to the caller, and answers 201 with its id", async () => {
    const response = await create();

    expect(response.status).toBe(201);
    expect((await response.json()).data).toEqual({ id: SOURCE_ID });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.write", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "feedbackDirectoryAssignment.write", {
      type: "feedbackDirectoryAssignment",
      feedbackDirectoryId: DATASET_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(mocks.resolveFormbricksMappingsInput).toHaveBeenCalledWith(
      formbricksSource.formbricksMappings,
      WORKSPACE_ID
    );
    expect(mocks.createFeedbackSourceWithMappings).toHaveBeenCalledWith(
      WORKSPACE_ID,
      { ...formbricksSource.source, createdBy: USER_ID },
      MAPPINGS
    );
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.feedbackSourceMutation,
      USER_ID
    );
    expect(lastAudit()).toMatchObject({
      action: "created",
      targetType: "feedbackSource",
      status: "success",
      organizationId: ORG_ID,
      targetId: SOURCE_ID,
    });
  });

  test("refuses a CSV mapping that leaves a required field unmapped with 422", async () => {
    const response = await create({
      source: { name: "Import", type: "csv", feedbackDirectoryId: DATASET_ID },
      fieldMappings: [{ sourceFieldId: "comment", targetFieldId: "value_text" }],
    });

    expect(response.status).toBe(422);
    expect((await response.json()).detail).toMatch(/CSV mapping is incomplete/);
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("answers another organization's dataset with the same 403 as a dataset that does not exist", async () => {
    mocks.findDataset.mockResolvedValue({ organizationId: "clorg22222222222222222222", workspaces: [] });
    const foreign = await create();
    mocks.findDataset.mockResolvedValue(null);
    const missing = await create();

    expect(foreign.status).toBe(403);
    expect(await withoutRequestId(foreign)).toEqual(await withoutRequestId(missing));
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("refuses a dataset not assigned to the workspace with 422 and the code the page translates", async () => {
    mocks.findDataset.mockResolvedValue({ organizationId: ORG_ID, workspaces: [] });
    const response = await create();

    expect(response.status).toBe(422);
    expect((await response.json()).details).toEqual({
      reason: "FEEDBACK_SOURCE_DIRECTORY_NOT_ASSIGNED_TO_WORKSPACE",
    });
  });

  test("refuses a caller without access to the dataset in this workspace", async () => {
    refuse("feedbackDirectoryAssignment.write");
    expect((await create()).status).toBe(403);
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("refuses a caller without write access to the workspace, before reading the dataset", async () => {
    refuse("workspace.write");
    expect((await create()).status).toBe(403);
    expect(mocks.findDataset).not.toHaveBeenCalled();
  });

  test("answers a taken name with 409", async () => {
    mocks.createFeedbackSourceWithMappings.mockRejectedValue(
      new InvalidInputError("FEEDBACK_SOURCE_NAME_DUPLICATE")
    );
    const response = await create();

    expect(response.status).toBe(409);
    expect((await response.json()).details).toEqual({ reason: "FEEDBACK_SOURCE_NAME_DUPLICATE" });
  });

  test("refuses a survey restricted to some members with 403 survey_not_workspace_visible", async () => {
    mocks.resolveFormbricksMappingsInput.mockRejectedValue(
      new OperationNotAllowedError(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE)
    );
    const response = await create();
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe("survey_not_workspace_visible");
    expect(body.detail).toBe(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE);
  });

  test.each([
    ["a Formbricks source without survey mappings", { source: formbricksSource.source }],
    ["a CSV source without field mappings", { source: { ...formbricksSource.source, type: "csv" } }],
    [
      "a creator in the body",
      { ...formbricksSource, source: { ...formbricksSource.source, createdBy: USER_ID } },
    ],
    [
      "a mapping with no questions",
      { ...formbricksSource, formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: [] }] },
    ],
    [
      "an unknown key in a survey mapping",
      { ...formbricksSource, formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1"], extra: 1 }] },
    ],
    [
      "an unknown key in a field mapping",
      {
        source: { ...formbricksSource.source, type: "csv" },
        fieldMappings: [{ sourceFieldId: "comment", targetFieldId: "value_text", extra: 1 }],
      },
    ],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await create(body)).status).toBe(400);
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    expect((await create(formbricksSource, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(
      403
    );
    expect(mocks.createFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });
});
