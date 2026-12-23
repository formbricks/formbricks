import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  instance,
  requestId,
  serializedSurvey,
  survey,
  updatedSurvey,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { queueV3AuditLog } from "@/app/api/v3/lib/audit";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { SurveyLinkedCreativesError } from "@/modules/ee/creatives/lib/linked-creatives";
import { deleteSurvey } from "@/modules/survey/lib/surveys";
import { getAuthorizedV3Survey } from "../authorization";
import { patchV3Survey } from "../patch-entry";
import {
  V3SurveyLanguageError,
  V3SurveyUnsupportedShapeError,
  serializeV3SurveyResource,
} from "../serializers";
import {
  deleteV3Survey,
  editV3SurveyBlocksResponse,
  getV3Survey,
  patchV3SurveyResponse,
  setV3SurveyBlockOrderResponse,
} from "./operations";

describe("getV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue(serializedSurvey);
  });

  test("returns a serialized survey resource with language selection", async () => {
    const response = await getV3Survey({
      surveyId: "survey_1",
      lang: ["en-US"],
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(200);
    expect(vi.mocked(getAuthorizedV3Survey)).toHaveBeenCalledWith({
      surveyId: "survey_1",
      authentication,
      access: "read",
      requestId,
      instance,
    });
    expect(vi.mocked(serializeV3SurveyResource)).toHaveBeenCalledWith(survey, RESOURCE_VISIBILITY, {
      lang: ["en-US"],
    });
    expect(await readJson(response)).toEqual({ data: serializedSurvey });
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await getV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
  });

  test("maps serializer language and shape errors to bad requests", async () => {
    vi.mocked(serializeV3SurveyResource).mockImplementationOnce(() => {
      throw new V3SurveyLanguageError("Unknown language", "xx-YY");
    });
    const languageResponse = await getV3Survey({
      surveyId: "survey_1",
      lang: ["xx-YY"],
      authentication,
      requestId,
      instance,
    });
    expect(languageResponse.status).toBe(400);
    expect((await readJson(languageResponse)).invalid_params?.[0]).toMatchObject({
      name: "lang",
      identifier: "xx-YY",
    });

    vi.mocked(serializeV3SurveyResource).mockImplementationOnce(() => {
      throw new V3SurveyUnsupportedShapeError("Unsupported shape");
    });
    const shapeResponse = await getV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });
    expect(shapeResponse.status).toBe(400);
  });

  test("maps database errors from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey).mockRejectedValue(new DatabaseError("db down"));

    const response = await getV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(500);
  });
});

describe("MCP confirmation on surveys with responses (ENG-6930)", () => {
  const liveSurvey = { ...survey, status: "inProgress" as const };
  const base = { surveyId: "survey_1", authentication, requestId, instance };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: liveSurvey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(prisma.response.findFirst, { partial: true, deep: true }).mockResolvedValue({
      id: "response_1",
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource, { partial: true, deep: true }).mockReturnValue(serializedSurvey);
    vi.mocked(deleteSurvey, { partial: true, deep: true }).mockResolvedValue(liveSurvey);
  });

  test("refuses a change to a live survey with responses until the call confirms, with the editor's caution", async () => {
    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: false },
    });

    expect(response.status).toBe(428);
    const body = await response.json();
    expect(body.detail).toBe(
      "This survey has responses. Changes may lead to inconsistencies. This may cause data inconsistencies in the survey summary. We recommend duplicating the survey instead. Pass confirm: true after the user agrees."
    );
    expect(patchV3Survey).not.toHaveBeenCalled();
    expect(prisma.response.findFirst).toHaveBeenCalledWith({
      where: { surveyId: "survey_1" },
      select: { id: true },
    });
  });

  test("lets the change through once the call confirms", async () => {
    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: true },
    });

    expect(response.status).toBe(200);
    expect(patchV3Survey).toHaveBeenCalled();
  });

  test("covers the block tools too", async () => {
    const edit = await editV3SurveyBlocksResponse({
      ...base,
      body: { ops: [{ op: "remove", id: "blk_a" }] },
      writeConfirmation: { confirmed: false },
    });
    const reorder = await setV3SurveyBlockOrderResponse({
      ...base,
      body: { order: ["blk_a"] },
      writeConfirmation: { confirmed: false },
    });

    expect([edit.status, reorder.status]).toEqual([428, 428]);
    expect(patchV3Survey).not.toHaveBeenCalled();
  });

  test("refuses deleting a survey with responses with the delete warning", async () => {
    const response = await deleteV3Survey({ ...base, writeConfirmation: { confirmed: false } });

    expect(response.status).toBe(428);
    expect((await response.json()).detail).toBe(
      "This survey has responses. Are you sure you want to delete this survey and all of its responses? Pass confirm: true after the user agrees."
    );
    expect(deleteSurvey).not.toHaveBeenCalled();

    expect((await deleteV3Survey({ ...base, writeConfirmation: { confirmed: true } })).status).toBe(204);
  });

  test("needs nothing on a survey without responses", async () => {
    vi.mocked(prisma.response.findFirst).mockResolvedValue(null);

    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: false },
    });

    expect(response.status).toBe(200);
  });

  test("needs nothing on a draft, which is not even checked for responses", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });

    const response = await patchV3SurveyResponse({
      ...base,
      body: { name: "Renamed" },
      writeConfirmation: { confirmed: false },
    });

    expect(response.status).toBe(200);
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });

  test("leaves the v3 HTTP API unchanged: no option, no check", async () => {
    const response = await patchV3SurveyResponse({ ...base, body: { name: "Renamed" } });

    expect(response.status).toBe(200);
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });
});

describe("deleteV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(deleteSurvey, { partial: true, deep: true }).mockResolvedValue(survey);
  });

  test("deletes an authorized survey and enriches the audit log", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await deleteV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(204);
    expect(vi.mocked(deleteSurvey)).toHaveBeenCalledWith("survey_1", {
      onCreativesUnlinked: expect.any(Function),
    });
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      oldObject: survey,
    });
  });

  test("409 survey_has_linked_creatives naming the creatives that still open the survey", async () => {
    const creatives = [{ id: "clcr1234567890123456789012", name: "Feedback tab" }];
    vi.mocked(deleteSurvey).mockRejectedValueOnce(new SurveyLinkedCreativesError("delete", creatives));

    const response = await deleteV3Survey({ surveyId: "survey_1", authentication, requestId, instance });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "survey_has_linked_creatives",
      detail: "Delete the creatives that open or show this survey before deleting it",
      details: { creatives },
      requestId,
    });
  });

  test("audits each archived creative the delete unlinked as an update by the same caller", async () => {
    const auditLog = {
      userId: "user_1",
      userType: "user",
      apiUrl: instance,
      eventId: "evt",
    } as unknown as TV3AuditLog;

    await deleteV3Survey({ surveyId: "survey_1", authentication, requestId, instance, auditLog });
    const [[, options]] = vi.mocked(deleteSurvey).mock.calls;
    await options?.onCreativesUnlinked?.([{ id: "cr_1", name: "Old tab" }], { organizationId: "org_1" });

    expect(queueV3AuditLog).toHaveBeenCalledWith(
      {
        userId: "user_1",
        userType: "user",
        apiUrl: instance,
        organizationId: "org_1",
        action: "updated",
        targetType: "creative",
        targetId: "cr_1",
        status: "success",
        oldObject: { surveyId: "survey_1" },
        newObject: { surveyId: null },
      },
      requestId,
      expect.anything()
    );
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await deleteV3Survey({
      surveyId: "survey_1",
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(deleteSurvey)).not.toHaveBeenCalled();
  });

  test("maps missing resource and database delete failures", async () => {
    vi.mocked(deleteSurvey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (
        await deleteV3Survey({
          surveyId: "survey_1",
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(deleteSurvey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (
        await deleteV3Survey({
          surveyId: "survey_1",
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(500);
  });
});
