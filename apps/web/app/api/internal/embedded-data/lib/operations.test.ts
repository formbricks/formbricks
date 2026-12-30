import {
  FIELD_ID,
  ORG_ID,
  USER_ID,
  VISIBLE_SURVEY_WHERE,
  WORKSPACE_ID,
  mocks,
  row,
} from "../__mocks__/route-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { bulkCreateSharedEmbeddedData } from "@/modules/embedded-data/lib/library-bulk-create";
import { EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS } from "@/modules/embedded-data/limits";
import { EmbeddedDataKeyConflictError, EmbeddedDataLibraryFullError } from "@/modules/embedded-data/types";
import {
  bulkCreateEmbeddedDataOperation,
  createEmbeddedDataOperation,
  listEmbeddedDataWithUsageOperation,
  promoteEmbeddedDataOperation,
  promoteSurveyEmbeddedFieldOperation,
  updateEmbeddedDataOperation,
} from "./operations";

/** The operations only the MCP tools call: they have no route, so nothing here goes through one. */

vi.mock("@/modules/embedded-data/lib/library-bulk-create", () => ({ bulkCreateSharedEmbeddedData: vi.fn() }));

const SURVEY_ID = "clsurv1111111111111111111";
const field = { key: "plan_tier", name: "Plan tier", source: "ingested" as const };

const context = () => ({
  authentication: { user: { id: USER_ID }, expires: "2099-01-01" },
  requestId: "req_1",
  instance: "/api/mcp",
  auditLog: { action: "created", targetType: "embeddedData" } as unknown as TV3AuditLog,
});
const bodyOf = async (response: Response) => (await response.json()) as Record<string, unknown>;
/** Whether the request's audit entry reaches the queue. */
const isAudited = async (auditLog: TV3AuditLog) => {
  await queueV3AuditLog(auditLog, "req_1", logger.withContext({}));
  return mocks.queueAuditEvent.mock.calls.length > 0;
};

describe("listEmbeddedDataWithUsageOperation", () => {
  test("answers the library with its usage, by the caller's own survey visibility", async () => {
    const survey = { id: SURVEY_ID, name: "Onboarding", status: "inProgress" };
    mocks.library.getSharedEmbeddedDataWithUsage.mockResolvedValue([
      { ...row(), surveyCount: 3, surveys: [survey], hiddenSurveyCount: 2 },
    ]);

    const response = await listEmbeddedDataWithUsageOperation({ ...context(), workspaceId: WORKSPACE_ID });

    expect(response.status).toBe(200);
    expect((await bodyOf(response)).data).toEqual([
      expect.objectContaining({ id: FIELD_ID, surveyCount: 3, surveys: [survey], hiddenSurveyCount: 2 }),
    ]);
    expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
    expect(mocks.library.getSharedEmbeddedDataWithUsage).toHaveBeenCalledWith(
      WORKSPACE_ID,
      VISIBLE_SURVEY_WHERE
    );
  });

  test("a caller without the workspace gets a 403 and reads nothing", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("no"));

    const response = await listEmbeddedDataWithUsageOperation({ ...context(), workspaceId: WORKSPACE_ID });

    expect(response.status).toBe(403);
    expect(mocks.library.getSharedEmbeddedDataWithUsage).not.toHaveBeenCalled();
  });
});

describe("bulkCreateEmbeddedDataOperation", () => {
  const bulkCreate = (fields: object[] = [field], ctx = context()) =>
    bulkCreateEmbeddedDataOperation({ ...ctx, workspaceId: WORKSPACE_ID, body: { fields } as never });
  const answer = (...statuses: ("created" | "unchanged" | "conflict")[]) =>
    vi.mocked(bulkCreateSharedEmbeddedData).mockResolvedValue({
      ok: true,
      rows: statuses.map((status, index) => ({ status, field: row({ key: `key_${index}` }) as never })),
    });

  test("201 with a row per field, the stored definition only on a conflict", async () => {
    answer("created", "unchanged", "conflict");
    const ctx = context();

    const response = await bulkCreate([field, field, field], ctx);

    expect(response.status).toBe(201);
    const { data } = (await bodyOf(response)) as { data: { summary: object; rows: object[] } };
    expect(data.summary).toEqual({ created: 1, unchanged: 1, conflict: 1 });
    expect(data.rows).toEqual([
      { index: 0, key: "key_0", id: FIELD_ID, status: "created" },
      { index: 1, key: "key_1", id: FIELD_ID, status: "unchanged" },
      {
        index: 2,
        key: "key_2",
        id: FIELD_ID,
        status: "conflict",
        stored: expect.objectContaining({ dataType: "string" }),
      },
    ]);
    expect(ctx.auditLog).toMatchObject({
      organizationId: ORG_ID,
      targetId: FIELD_ID,
      newObject: { workspaceId: WORKSPACE_ID, fields: [expect.objectContaining({ key: "key_0" })] },
    });
    expect(await isAudited(ctx.auditLog)).toBe(true);
    expect(mocks.applyRateLimit).toHaveBeenCalledTimes(1);
  });

  test("several created fields name no single audit target", async () => {
    answer("created", "created");
    const ctx = context();

    await bulkCreate([field, field], ctx);

    expect(ctx.auditLog.targetId).toBeUndefined();
  });

  test("200 and no audit event when every key was there already", async () => {
    answer("unchanged");
    const ctx = context();

    expect((await bulkCreate([field], ctx)).status).toBe(200);
    expect(await isAudited(ctx.auditLog)).toBe(false);
  });

  test("422 names every bad field", async () => {
    vi.mocked(bulkCreateSharedEmbeddedData).mockResolvedValue({
      ok: false,
      issues: [
        { index: 0, field: "key", message: "Key is reserved" },
        { index: 2, field: "key", message: "Repeated", code: "duplicate_identifier" },
      ],
    });

    const response = await bulkCreate();

    expect(response.status).toBe(422);
    expect((await bodyOf(response)).invalid_params).toEqual([
      { name: "fields.0.key", reason: "Key is reserved" },
      { name: "fields.2.key", reason: "Repeated", code: "duplicate_identifier" },
    ]);
  });

  test("takes the most fields a call may carry, and 422s one more before writing", async () => {
    answer("created");
    const fields = Array.from({ length: EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS }, () => field);

    expect((await bulkCreate(fields)).status).toBe(201);
    const response = await bulkCreate([...fields, field]);

    expect(response.status).toBe(422);
    expect((await bodyOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "fields", code: "limit_exceeded" }),
    ]);
    expect(bulkCreateSharedEmbeddedData).toHaveBeenCalledTimes(1);
  });

  test("a full library is a 422 on `fields`", async () => {
    vi.mocked(bulkCreateSharedEmbeddedData).mockRejectedValue(new EmbeddedDataLibraryFullError());

    const response = await bulkCreate();

    expect(response.status).toBe(422);
    expect((await bodyOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "fields", code: "limit_exceeded" }),
    ]);
  });

  test("a key another writer took meanwhile is a 409", async () => {
    vi.mocked(bulkCreateSharedEmbeddedData).mockRejectedValue(new EmbeddedDataKeyConflictError());

    expect((await bulkCreate()).status).toBe(409);
  });

  test("a caller without write access writes nothing", async () => {
    mocks.assertCan.mockRejectedValue(new AuthorizationError("no"));

    expect((await bulkCreate()).status).toBe(403);
    expect(bulkCreateSharedEmbeddedData).not.toHaveBeenCalled();
    expect(mocks.applyRateLimit).not.toHaveBeenCalled();
  });
});

describe("promoteSurveyEmbeddedFieldOperation", () => {
  const promote = (ctx = context()) =>
    promoteSurveyEmbeddedFieldOperation({
      ...ctx,
      surveyId: SURVEY_ID,
      storageKey: "plan",
      body: { key: "plan_tier" },
    });

  beforeEach(() => {
    mocks.library.getSurveyEmbeddedField.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      field: { id: FIELD_ID, libraryKey: null },
    });
  });

  test("promotes the field stored under the key", async () => {
    const ctx = context();
    const response = await promote(ctx);

    expect(response.status).toBe(200);
    expect(mocks.library.promoteEmbeddedDataToShared).toHaveBeenCalledWith(FIELD_ID, WORKSPACE_ID, {
      key: "plan_tier",
    });
    expect(ctx.auditLog).toMatchObject({ targetId: FIELD_ID, organizationId: ORG_ID });
    expect(ctx.auditLog?.newObject).toMatchObject({ id: FIELD_ID });
  });

  test("without write on the survey, answers 403 before looking at its fields", async () => {
    mocks.can.mockResolvedValue(false);
    const ctx = context();

    expect((await promote(ctx)).status).toBe(403);
    // The refused probe is audited with what it aimed at.
    expect(ctx.auditLog?.newObject).toEqual({ surveyId: SURVEY_ID, storageKey: "plan" });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "survey.write", {
      type: "survey",
      id: SURVEY_ID,
    });
    expect(mocks.library.getSurveyEmbeddedField).not.toHaveBeenCalled();
    expect(mocks.library.promoteEmbeddedDataToShared).not.toHaveBeenCalled();
  });

  test("without write on the workspace, answers the same 403", async () => {
    mocks.can.mockResolvedValueOnce(false);
    const surveyRefusal = await bodyOf(await promote());
    mocks.assertCan.mockRejectedValue(new AuthorizationError("no"));
    const workspaceRefusal = await bodyOf(await promote());

    expect(workspaceRefusal).toEqual(surveyRefusal);
    expect(mocks.library.promoteEmbeddedDataToShared).not.toHaveBeenCalled();
  });

  test("a survey deleted after the access check answers 403", async () => {
    mocks.library.getSurveyEmbeddedField.mockResolvedValue(null);

    expect((await promote()).status).toBe(403);
  });

  test("a storage key the survey doesn't have is a 422 naming it", async () => {
    mocks.library.getSurveyEmbeddedField.mockResolvedValue({ workspaceId: WORKSPACE_ID, field: null });

    const response = await promote();

    expect(response.status).toBe(422);
    expect((await bodyOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "storageKey", code: "dangling_reference" }),
    ]);
  });

  test("a field already in the library is a 409 with its key", async () => {
    mocks.library.getSurveyEmbeddedField.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      field: { id: FIELD_ID, libraryKey: "plan_tier" },
    });
    const ctx = context();

    const response = await promote(ctx);

    expect(response.status).toBe(409);
    expect((await bodyOf(response)).details).toEqual({
      reason: "already_shared",
      existingId: FIELD_ID,
      key: "plan_tier",
    });
    expect(await isAudited(ctx.auditLog)).toBe(false);
  });
});

describe("refusals the routes share", () => {
  test("a full library is a 422 on `key` for a create and a promote", async () => {
    mocks.library.createSharedEmbeddedData.mockRejectedValue(new EmbeddedDataLibraryFullError());
    mocks.library.promoteEmbeddedDataToShared.mockRejectedValue(new EmbeddedDataLibraryFullError());

    for (const response of [
      await createEmbeddedDataOperation({ ...context(), workspaceId: WORKSPACE_ID, body: field }),
      await promoteEmbeddedDataOperation({
        ...context(),
        embeddedDataId: FIELD_ID,
        body: { key: "plan_tier" },
      }),
    ]) {
      expect(response.status).toBe(422);
      expect((await bodyOf(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "key", code: "limit_exceeded" }),
      ]);
    }
  });

  test("updating a survey's own field answers 403, like an unknown id", async () => {
    mocks.library.updateSharedEmbeddedData.mockRejectedValue(
      new ResourceNotFoundError("embeddedData", FIELD_ID)
    );
    const update = () =>
      updateEmbeddedDataOperation({ ...context(), embeddedDataId: FIELD_ID, body: { name: "New" } });

    const ownField = await update();
    mocks.library.getEmbeddedDataWorkspaceId.mockResolvedValue(null);
    const unknown = await update();

    expect(ownField.status).toBe(403);
    expect(await bodyOf(ownField)).toEqual(await bodyOf(unknown));
  });
});
