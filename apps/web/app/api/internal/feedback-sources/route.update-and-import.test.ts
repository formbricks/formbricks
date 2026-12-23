import {
  MAPPINGS,
  ORG_ID,
  SOURCE_ID,
  SURVEY_ID,
  type TOptions,
  USER_ID,
  WORKSPACE_ID,
  actor,
  base,
  create,
  formbricksSource,
  importSource,
  lastAudit,
  mocks,
  refuse,
  scope,
  send,
  withoutRequestId,
} from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import { INTEGRATION_MAPPING_TEXT_MAX_LENGTH } from "@/app/api/internal/integrations/schemas";
import { IDENTIFIER_MAX_LENGTH, PICKED_ITEMS_MAX } from "@/app/api/internal/lib/limits";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import { importHistoricalResponses } from "@/lib/feedback-source/import";
import { SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE } from "@/lib/survey/visibility/outbound";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST as IMPORT } from "./[feedbackSourceId]/imports/route";
import { DELETE, PATCH } from "./[feedbackSourceId]/route";
import { FEEDBACK_SOURCE_FIELD_ID_MAX_LENGTH } from "./schemas";

const OTHER_WORKSPACE_ID = "clwork2222222222222222222";
const sourceProps = (id = SOURCE_ID) => ({ params: Promise.resolve({ feedbackSourceId: id }) }) as never;
const update = (body: unknown, id = SOURCE_ID) =>
  PATCH(send("PATCH", `${base}/${id}`, body), sourceProps(id));
const remove = (id = SOURCE_ID, options?: TOptions) =>
  DELETE(send("DELETE", `${base}/${id}`, undefined, options), sourceProps(id));
const runImport = () =>
  IMPORT(send("POST", `${base}/${SOURCE_ID}/imports`, { surveyId: SURVEY_ID }), sourceProps());

const sourceWrites = [
  ["create", () => create()],
  ["update", () => update({ source: { name: "Renamed" } })],
  ["delete", () => remove()],
] as const;

describe("PATCH /api/internal/feedback-sources/{feedbackSourceId}", () => {
  test("authorizes against the workspace the source lives in, and keeps the surveys it already maps", async () => {
    mocks.getFeedbackSourceScope.mockResolvedValue(scope({ workspaceId: OTHER_WORKSPACE_ID }));
    const response = await update({
      source: { name: "Renamed" },
      formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1", "q2"] }],
    });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: SOURCE_ID });
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "workspace.write", {
      type: "workspace",
      id: OTHER_WORKSPACE_ID,
    });
    expect(mocks.resolveFormbricksMappingsInput).toHaveBeenCalledWith(
      [{ surveyId: SURVEY_ID, elementIds: ["q1", "q2"] }],
      OTHER_WORKSPACE_ID,
      [SURVEY_ID]
    );
    expect(mocks.updateFeedbackSourceWithMappings).toHaveBeenCalledWith(
      SOURCE_ID,
      OTHER_WORKSPACE_ID,
      { name: "Renamed" },
      MAPPINGS
    );
    expect(lastAudit()).toMatchObject({
      status: "success",
      targetId: SOURCE_ID,
      oldObject: scope({ workspaceId: OTHER_WORKSPACE_ID }),
    });
  });

  test("pauses a source", async () => {
    expect((await update({ source: { status: "paused" } })).status).toBe(200);
    expect(mocks.updateFeedbackSourceWithMappings).toHaveBeenCalledWith(
      SOURCE_ID,
      WORKSPACE_ID,
      { status: "paused" },
      undefined
    );
  });

  test("answers a missing source with the same 403 as one in a workspace the caller can't write", async () => {
    mocks.getFeedbackSourceScope.mockResolvedValue(null);
    const missing = await update({ source: { name: "x" } });
    mocks.getFeedbackSourceScope.mockResolvedValue(scope({ workspaceId: OTHER_WORKSPACE_ID }));
    refuse("workspace.write");
    const unreachable = await update({ source: { name: "x" } });

    expect(missing.status).toBe(403);
    expect(await withoutRequestId(missing)).toEqual(await withoutRequestId(unreachable));
    expect(mocks.updateFeedbackSourceWithMappings).not.toHaveBeenCalled();
    expect(lastAudit()).toMatchObject({ status: "failure", targetId: SOURCE_ID });
  });

  test("answers 400 for a sync timestamp, which is the sync's to write", async () => {
    expect((await update({ source: { lastSyncAt: null } })).status).toBe(400);
    expect(mocks.updateFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });

  test.each([
    ["a survey mapping", { formbricksMappings: [{ surveyId: SURVEY_ID, elementIds: ["q1"], extra: 1 }] }],
    ["a field mapping", { fieldMappings: [{ sourceFieldId: "a", targetFieldId: "value_text", extra: 1 }] }],
  ])("answers 400 for an unknown key in %s", async (_label, body) => {
    expect((await update(body)).status).toBe(400);
    expect(mocks.updateFeedbackSourceWithMappings).not.toHaveBeenCalled();
  });
});

describe("feedback source input limits", () => {
  const text = (length: number) => "a".repeat(length);
  const surveyMapping = (elementIds: string[]) => ({ surveyId: SURVEY_ID, elementIds });
  const fieldMapping = (overrides: Record<string, unknown> = {}) => ({
    sourceFieldId: "comment",
    targetFieldId: "value_text",
    ...overrides,
  });

  const expectCap = async (
    sendRequest: (body: unknown) => Promise<Response>,
    accepted: number,
    field: string,
    max: number,
    build: (n: number) => unknown
  ) => {
    expect((await sendRequest(build(max))).status).toBe(accepted);
    const response = await sendRequest(build(max + 1));
    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([expect.objectContaining({ name: field })]);
  };

  test("a new source's name: 255 characters", async () => {
    await expectCap(create, 201, "source.name", 255, (n) => ({
      ...formbricksSource,
      source: { ...formbricksSource.source, name: text(n) },
    }));
  });

  test.each([
    ["source.name", 255, (n: number) => ({ source: { name: text(n) } })],
    [
      "formbricksMappings",
      PICKED_ITEMS_MAX,
      (n: number) => ({ formbricksMappings: Array.from({ length: n }, () => surveyMapping(["q1"])) }),
    ],
    [
      "formbricksMappings.0.elementIds",
      V3_REQUEST_ARRAY_MAX_ITEMS,
      (n: number) => ({ formbricksMappings: [surveyMapping(Array.from({ length: n }, (_, i) => `q${i}`))] }),
    ],
    [
      "formbricksMappings.0.elementIds.0",
      IDENTIFIER_MAX_LENGTH,
      (n: number) => ({ formbricksMappings: [surveyMapping([text(n)])] }),
    ],
    [
      "fieldMappings",
      PICKED_ITEMS_MAX,
      (n: number) => ({ fieldMappings: Array.from({ length: n }, () => fieldMapping()) }),
    ],
    [
      "fieldMappings.0.sourceFieldId",
      FEEDBACK_SOURCE_FIELD_ID_MAX_LENGTH,
      (n: number) => ({ fieldMappings: [fieldMapping({ sourceFieldId: text(n) })] }),
    ],
    [
      "fieldMappings.0.staticValue",
      INTEGRATION_MAPPING_TEXT_MAX_LENGTH,
      (n: number) => ({ fieldMappings: [fieldMapping({ staticValue: text(n) })] }),
    ],
  ])("an update's %s: takes %i, answers 400 naming it one past", async (field, max, build) => {
    await expectCap(update, 200, field, max, build);
  });
});

describe("DELETE /api/internal/feedback-sources/{feedbackSourceId}", () => {
  test("removes the source with a 204 and audits what was removed", async () => {
    const response = await remove();

    expect(response.status).toBe(204);
    expect(mocks.deleteFeedbackSource).toHaveBeenCalledWith(SOURCE_ID, WORKSPACE_ID);
    expect(lastAudit()).toMatchObject({
      action: "deleted",
      targetType: "feedbackSource",
      status: "success",
      oldObject: { id: SOURCE_ID },
    });
  });

  test("refuses a caller without access to the source's dataset, and deletes nothing", async () => {
    refuse("feedbackDirectoryAssignment.write");
    expect((await remove()).status).toBe(403);
    expect(mocks.deleteFeedbackSource).not.toHaveBeenCalled();
  });

  test("refuses a request with neither Sec-Fetch-Site nor Origin (CSRF, fail-safe)", async () => {
    expect((await remove(SOURCE_ID, { headers: {} })).status).toBe(403);
    expect(mocks.deleteFeedbackSource).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/feedback-sources/{feedbackSourceId}/imports", () => {
  test("queues and audits the authorized import", async () => {
    const response = await runImport();

    expect(response.status).toBe(202);
    expect((await response.json()).data).toEqual({ jobId: "42" });
    expect(mocks.enqueueImport).toHaveBeenCalledWith({
      configRevision: expect.stringMatching(/^[0-9a-f]{64}$/),
      feedbackSourceId: SOURCE_ID,
      surveyId: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(importHistoricalResponses).not.toHaveBeenCalled();
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(
      rateLimitConfigs.actions.historicalResponseImport,
      USER_ID
    );
    expect(mocks.assertCan).toHaveBeenCalledWith(actor, "survey.response_read", {
      type: "survey",
      id: SURVEY_ID,
    });
    expect(mocks.assertVisible).toHaveBeenCalledWith([SURVEY_ID]);
    expect(lastAudit()).toMatchObject({ status: "success", newObject: { jobId: "42" } });
  });

  test("re-imports newly mapped questions but deduplicates equivalent mappings", async () => {
    const revisionFor = async (elementIds: string[]) => {
      mocks.getFeedbackSourceWithMappingsById.mockResolvedValue(importSource(elementIds));
      expect((await runImport()).status).toBe(202);
      return mocks.enqueueImport.mock.lastCall?.[0].configRevision;
    };

    const original = await revisionFor(["q1"]);
    const expanded = await revisionFor(["q1", "q2"]);
    expect(expanded).not.toBe(original);
    expect(await revisionFor(["q2", "q1"])).toBe(expanded);
  });

  test("refuses a survey in another workspace", async () => {
    mocks.getSurvey.mockResolvedValue({ id: SURVEY_ID, workspaceId: OTHER_WORKSPACE_ID });
    expect((await runImport()).status).toBe(403);
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  test("requires response read access", async () => {
    refuse("survey.response_read");
    expect((await runImport()).status).toBe(403);
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  test("refuses a restricted survey (ENG-3283)", async () => {
    mocks.assertVisible.mockRejectedValue(new OperationNotAllowedError(SURVEY_NOT_WORKSPACE_VISIBLE_MESSAGE));
    const response = await runImport();

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("survey_not_workspace_visible");
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });

  test("refuses a CSV source", async () => {
    mocks.getFeedbackSourceWithMappingsById.mockResolvedValue({ id: SOURCE_ID, type: "csv" });
    expect((await runImport()).status).toBe(422);
    expect(mocks.enqueueImport).not.toHaveBeenCalled();
  });
});

describe("every source route", () => {
  const routes = [...sourceWrites, ["import", runImport]] as const;
  const writes = [
    mocks.createFeedbackSourceWithMappings,
    mocks.updateFeedbackSourceWithMappings,
    mocks.deleteFeedbackSource,
    mocks.enqueueImport,
  ];

  // ENG-3683: a lapsed licence leaves the datasets behind, so the dataset checks alone don't stop this.
  test.each(routes)(
    "%s refuses an organization without the Unify licence, before spending budget or writing",
    async (_name, sendRequest) => {
      mocks.isUnifyEnabled.mockResolvedValue(false);

      const response = await sendRequest();

      expect(response.status).toBe(403);
      expect((await response.json()).detail).toMatch(/^Unify Feedback is not enabled for this organization/);
      expect(mocks.isUnifyEnabled).toHaveBeenCalledWith(ORG_ID);
      // The route wrapper's own `api:internal` budget is spent before any handler; these are the sources'.
      for (const budget of [
        rateLimitConfigs.actions.feedbackSourceMutation,
        rateLimitConfigs.actions.historicalResponseImport,
      ]) {
        expect(mocks.applyRateLimit).not.toHaveBeenCalledWith(budget, USER_ID);
      }
      for (const write of writes) expect(write).not.toHaveBeenCalled();
    }
  );

  test.each(routes)(
    "%s checks the licence only after the caller is authorized, so it reveals nothing to outsiders",
    async (_name, sendRequest) => {
      refuse("workspace.write");

      expect((await sendRequest()).status).toBe(403);
      expect(mocks.isUnifyEnabled).not.toHaveBeenCalled();
    }
  );
});

describe("every source write", () => {
  test.each(sourceWrites)(
    "%s spends the per-user source budget and records the source and organization",
    async (_name, sendRequest) => {
      expect((await sendRequest()).ok).toBe(true);
      expect(mocks.applyRateLimit).toHaveBeenCalledWith(
        rateLimitConfigs.actions.feedbackSourceMutation,
        USER_ID
      );
      expect(lastAudit()).toMatchObject({ status: "success", organizationId: ORG_ID, targetId: SOURCE_ID });
    }
  );
});
