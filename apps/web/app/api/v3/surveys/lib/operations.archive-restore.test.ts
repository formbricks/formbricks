import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  instance,
  requestId,
  survey,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";
import { archiveSurvey, restoreSurvey } from "@/modules/survey/lib/surveys";
import { getAuthorizedV3Survey } from "../authorization";
import { archiveV3Survey, restoreV3Survey } from "./operations";

describe("archiveV3Survey", () => {
  const archivePrevious = { id: "survey_1", status: "draft" as const, archivedAt: null };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(archiveSurvey, { partial: true, deep: true }).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: new Date(),
      changed: true,
      previous: archivePrevious,
    });
  });

  test("archives an authorized survey and enriches the audit log from the locked row", async () => {
    // The pre-read disagrees with what the service read under the lock; the audit must follow the service.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, status: "inProgress" },
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    const auditLog = {} as TV3AuditLog;

    const response = await archiveV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: "survey_1",
      authentication,
      access: "readWrite",
      requestId,
      instance,
    });
    expect(vi.mocked(archiveSurvey)).toHaveBeenCalledWith("survey_1");
    expect(skipV3AuditLog).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
    });
    // Exact, so reverting either object to the pre-read fails (it carries `inProgress`).
    expect(auditLog.oldObject).toEqual(archivePrevious);
    expect(auditLog.newObject).toEqual({ id: "survey_1", status: "paused", archivedAt: expect.any(Date) });
    // Archive is not a restore: an unconditional spread must not add the key (even as undefined).
    expect(auditLog.newObject).not.toHaveProperty("retentionExemptionId");
  });

  test("skips an archive the service wrote nothing for, even when the pre-read saw it live", async () => {
    const auditLog = {} as TV3AuditLog;
    const archivedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.mocked(archiveSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt,
      changed: false,
      previous: { id: "survey_1", status: "paused", archivedAt },
    });

    const response = await archiveV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
    expect(auditLog.oldObject).toEqual({ id: "survey_1", status: "paused", archivedAt });
  });

  test("audits an archive that wrote even though the pre-read saw it archived", async () => {
    const auditLog = {} as TV3AuditLog;
    const archivedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, archivedAt },
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });

    const response = await archiveV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).not.toHaveBeenCalled();
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await archiveV3Survey({ surveyId: "survey_1", authentication, requestId, instance });

    expect(response.status).toBe(403);
    expect(vi.mocked(archiveSurvey)).not.toHaveBeenCalled();
  });

  test("maps missing resource and database failures", async () => {
    vi.mocked(archiveSurvey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (await archiveV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(403);

    vi.mocked(archiveSurvey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (await archiveV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(500);
  });
});

describe("restoreV3Survey", () => {
  const archivedSurvey = { ...survey, archivedAt: new Date("2026-01-01T00:00:00.000Z") };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: archivedSurvey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(restoreSurvey, { partial: true, deep: true }).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
      changed: true,
      previous: { id: "survey_1", status: "draft", archivedAt: archivedSurvey.archivedAt },
    });
  });

  test("restores an authorized survey and enriches the audit log from the locked row", async () => {
    // The pre-read disagrees with the service's locked row; the audit must follow the service.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...archivedSurvey, status: "inProgress" },
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    const auditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    // An API key has no user to record on a retention exemption the restore makes.
    expect(vi.mocked(restoreSurvey)).toHaveBeenCalledWith("survey_1", { restoredById: null });
    // No exemption made, no exemption event.
    expect(vi.mocked(queueV3AuditLog)).not.toHaveBeenCalled();
    expect(skipV3AuditLog).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
    });
    // Exact, so reverting either object to the pre-read fails (it carries `inProgress`).
    expect(auditLog.oldObject).toEqual({
      id: "survey_1",
      status: "draft",
      archivedAt: archivedSurvey.archivedAt,
    });
    expect(auditLog.newObject).toEqual({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
    });
    expect(auditLog.newObject).toHaveProperty("retentionExemptionId", null);
  });

  test("audits a restore that wrote even though the pre-read saw it live", async () => {
    // The pre-read is live; a concurrent archive landed before the service's lock, so it really restores.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    const auditLog = {} as TV3AuditLog;
    const archivedAt = new Date("2026-01-01T00:00:00.000Z");
    vi.mocked(restoreSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
      changed: true,
      previous: { id: "survey_1", status: "draft", archivedAt },
    });

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).not.toHaveBeenCalled();
    // A concurrent archive of the pre-read draft sets archivedAt but leaves status `draft`.
    expect(auditLog.oldObject).toEqual({ id: "survey_1", status: "draft", archivedAt });
  });

  test("keeps a no-op restore out of the audit trail", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(restoreSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: null,
      changed: false,
      previous: { id: "survey_1", status: "draft", archivedAt: null },
    });
    const auditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(skipV3AuditLog).toHaveBeenCalledWith(auditLog);
    expect(auditLog.oldObject).toEqual({ id: "survey_1", status: "draft", archivedAt: null });
  });

  test("records the signed-in user as the restorer, and the retention exemption in the audit log", async () => {
    vi.mocked(restoreSurvey).mockResolvedValue({
      id: "survey_1",
      status: "paused",
      archivedAt: null,
      retentionExemptionId: "exemption_1",
      changed: true,
      previous: { id: "survey_1", status: "draft", archivedAt: archivedSurvey.archivedAt },
    });
    const auditLog: TV3AuditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication: { user: { id: "user_1" } } as unknown as TV3Authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(restoreSurvey)).toHaveBeenCalledWith("survey_1", { restoredById: "user_1" });
    expect(auditLog.newObject).toMatchObject({ retentionExemptionId: "exemption_1" });
    // The exemption gets its own event, like one made through the exemptions API.
    expect(vi.mocked(queueV3AuditLog)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "retentionExemption",
        targetId: "exemption_1",
        organizationId: "org_1",
        status: "success",
        newObject: { surveyId: "survey_1", policy: "surveys", source: "restore" },
      }),
      requestId,
      expect.anything()
    );
    // The lifecycle ack stays the minimal shape.
    expect((await response.json()).data).toEqual({ id: "survey_1", status: "paused", archivedAt: null });
  });

  test("refuses a survey that is being purged with a 403 that says why", async () => {
    vi.mocked(restoreSurvey).mockRejectedValueOnce(new SurveyPurgingError());
    const auditLog = {} as TV3AuditLog;

    const response = await restoreV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body.code).toBe("forbidden");
    expect(body.detail).toBe("This survey is being permanently deleted and can't be restored.");
    expect(auditLog.newObject).toBeUndefined();
  });

  test("maps missing resource and database failures", async () => {
    vi.mocked(restoreSurvey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (await restoreV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(403);

    vi.mocked(restoreSurvey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (await restoreV3Survey({ surveyId: "survey_1", authentication, requestId, instance })).status
    ).toBe(500);
  });
});
