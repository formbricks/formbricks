import {
  RESOURCE_VISIBILITY,
  authResult,
  authentication,
  instance,
  requestId,
  serializedSurvey,
  serializedUpdatedSurvey,
  sessionAuthentication,
  survey,
  updatedSurvey,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DatabaseError, ResourceNotFoundError, TooManyRequestsError } from "@formbricks/types/errors";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { getAuthorizedV3Survey } from "../authorization";
import { V3SurveyEmbeddedFieldsError } from "../embedded-fields";
import { patchV3Survey } from "../patch-entry";
import { V3SurveyStoredDocumentError } from "../patch-write-outcomes";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import { V3SurveyUnsupportedShapeError, serializeV3SurveyResource } from "../serializers";
import { V3SurveyWritePermissionError } from "../write-permissions";
import { patchV3SurveyResponse } from "./operations";

describe("patchV3SurveyResponse", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The fixture is live (`archivedAt: null`), so the read-only guard lets patches through.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey,
      authResult,
      response: null,
      visibility: RESOURCE_VISIBILITY,
    });
    vi.mocked(patchV3Survey, { partial: true, deep: true }).mockResolvedValue(updatedSurvey);
    vi.mocked(serializeV3SurveyResource).mockImplementation((input) => {
      return input.name === "Updated Survey"
        ? (serializedUpdatedSurvey as ReturnType<typeof serializeV3SurveyResource>)
        : (serializedSurvey as ReturnType<typeof serializeV3SurveyResource>);
    });
  });

  test("reports a stored survey that fails the v3 contract as a state error, not a client error", async () => {
    // ENG-3070: the caller sent { name }, so invalid_params naming blocks.* is about the stored
    // survey. A distinct code says so rather than looking like a malformed request.
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyStoredDocumentError([
        { name: "blocks.0.elements.0.headline", reason: "missing translation" },
      ])
    );

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { name: "Renamed" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("stored_survey_invalid");
    expect(body.detail).toMatch(/into the stored survey/);
    expect(body.invalid_params).toEqual([expect.objectContaining({ name: "blocks.0.elements.0.headline" })]);
  });

  test("answers formats that disagree with 400 naming the path (ENG-6930)", async () => {
    vi.mocked(patchV3Survey).mockRejectedValue(
      new V3SurveyEmbeddedFieldsError([{ name: "variables.0.name", reason: "Variable name differs" }])
    );

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { embeddedFields: [], variables: [] },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "variables.0.name", reason: "Variable name differs" },
    ]);
  });

  test("patches an authorized survey, serializes it, and enriches the audit log", async () => {
    const auditLog = {} as TV3AuditLog;
    const patchBody = { name: "Updated Survey" };

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: patchBody,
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
    // No `updatedAt` in the body → no precondition, last-write-wins as documented.
    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(survey, patchBody, {
      requestId,
      organizationId: "org_1",
      precondition: undefined,
      reportedVisibility: serializedSurvey,
      // ENG-3282: the caller's visible-survey clause, for targeting references.
      visibleSurveyWhere: expect.any(Object),
      targetingActor: expect.any(Object),
      // ENG-3641: the write report the custom CSS warnings come back through.
      report: {},
      // The custom CSS budget's principal: this fixture's authentication names no user or key.
      customCssPrincipal: "api_key_1",
      actor: { type: "apiKey", id: "api_key_1" },
    });
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      oldObject: serializedSurvey,
      newObject: serializedUpdatedSurvey,
    });
    expect(await readJson(response)).toEqual({ data: serializedUpdatedSurvey });
  });

  test("returns authorization responses from survey access", async () => {
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: null,
      authResult: null,
      response: problemForbidden(requestId, "nope", instance),
    });

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { name: "Updated Survey" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("evaluates a round-tripped updatedAt before the body is validated", async () => {
    // A stale echo must answer 409 re-read-and-retry, not a 422 blaming the request for blocks that no
    // longer fit a survey that moved on. So the pipeline reads it off the body itself, ahead of prepare.
    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { name: "Stale", updatedAt: "2020-01-01T00:00:00.000Z" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(409);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("forwards a matching round-tripped updatedAt as the write precondition", async () => {
    const body = { name: "Fresh", updatedAt: "2026-01-01T00:00:00.000Z" };

    await patchV3SurveyResponse({ surveyId: "survey_1", body, authentication, requestId, instance });

    expect(vi.mocked(patchV3Survey)).toHaveBeenCalledWith(survey, body, {
      requestId,
      organizationId: "org_1",
      precondition: { expectedUpdatedAt: new Date("2026-01-01T00:00:00.000Z") },
      reportedVisibility: expect.anything(),
      // ENG-3282: the caller's visible-survey clause, for targeting references.
      visibleSurveyWhere: expect.any(Object),
      targetingActor: expect.any(Object),
      // ENG-3641: the write report the custom CSS warnings come back through.
      report: {},
      // The custom CSS budget's principal: this fixture's authentication names no user or key.
      customCssPrincipal: "api_key_1",
      actor: { type: "apiKey", id: "api_key_1" },
    });
  });

  test("charges custom CSS processing to the caller and answers a spent budget with 429", async () => {
    // The patch decides whether it processes CSS; the operation only names who pays for it — the same
    // user or key CSS validation charges, so REST, MCP and the editor share one budget.
    vi.mocked(patchV3Survey).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { customCss: { light: "a{}", dark: null } },
      authentication: sessionAuthentication,
      requestId,
      instance,
    });

    expect(vi.mocked(patchV3Survey).mock.lastCall?.[2]?.customCssPrincipal).toBe("user_1");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
  });

  test("rejects patches to an archived survey with 422 and does not patch", async () => {
    // archivedAt is read from the survey already loaded by getAuthorizedV3Survey — no extra query.
    vi.mocked(getAuthorizedV3Survey, { partial: true, deep: true }).mockResolvedValue({
      survey: { ...survey, archivedAt: new Date() },
      authResult,
      response: null,
    });

    const response = await patchV3SurveyResponse({
      surveyId: "survey_1",
      body: { status: "inProgress" },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    expect(vi.mocked(patchV3Survey)).not.toHaveBeenCalled();
  });

  test("maps validation, shape, permission, missing resource, and database errors", async () => {
    vi.mocked(patchV3Survey).mockRejectedValueOnce(
      new V3SurveyReferenceValidationError([{ name: "blocks.0", reason: "Unknown element" }])
    );
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(422);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new V3SurveyUnsupportedShapeError("Unsupported"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(400);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new V3SurveyWritePermissionError("No external URLs"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new ResourceNotFoundError("Survey", "survey_1"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(patchV3Survey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (
        await patchV3SurveyResponse({
          surveyId: "survey_1",
          body: { blocks: [] },
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(500);
  });
});
