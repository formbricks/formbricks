import {
  authResult,
  authentication,
  createBody,
  instance,
  parsedCreateBody,
  requestId,
  serializedSurvey,
  sessionAuthentication,
  survey,
  workspaceId,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DatabaseError,
  ResourceNotFoundError,
  TooManyRequestsError,
  ValidationError,
} from "@formbricks/types/errors";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { capturePostHogEvent } from "@/lib/posthog";
import {
  SurveyCreationVisibilityNotAllowedError,
  SurveyCreationVisibilityNotEnabledError,
} from "@/lib/survey/visibility/creation";
import { SurveyWriteAfterCommitError } from "@/lib/survey/write-transaction";
import { V3SurveyCreatePermissionError, V3SurveyInputValidationError, createV3Survey } from "../create";
import { V3SurveyEmbeddedFieldsError } from "../embedded-fields";
import { V3SurveyReferenceValidationError } from "../reference-validation";
import { V3SurveyUnsupportedShapeError, serializeV3SurveyResource } from "../serializers";
import { createV3SurveyResponse, createV3SurveyResponseFromRawInput } from "./operations";

describe("createV3SurveyResponse", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(authResult);
    vi.mocked(createV3Survey, { partial: true }).mockResolvedValue(survey);
    vi.mocked(serializeV3SurveyResource, { partial: true }).mockReturnValue(serializedSurvey);
  });

  test("creates a survey, serializes it, and enriches the audit log", async () => {
    const auditLog = {} as TV3AuditLog;

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
      auditLog,
    });

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe("/api/v3/surveys/survey_1");
    // Negative control for the level, not just the check: validateV3Survey was moved across this
    // same seam from "readWrite" to "read" because it writes nothing. Create does write, so it must
    // stay at "readWrite" — without this, the same move here would pass the suite.
    expect(vi.mocked(requireV3WorkspaceAccess)).toHaveBeenCalledWith(
      authentication,
      workspaceId,
      "readWrite",
      requestId,
      instance
    );
    expect(vi.mocked(createV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        name: "Customer Survey",
        type: "link",
        status: "draft",
        defaultLanguage: "en-US",
        metadata: {},
        blocks: [
          expect.objectContaining({
            elements: [
              expect.objectContaining({
                headline: { default: "What should we improve?" },
              }),
            ],
          }),
        ],
      }),
      authentication,
      requestId,
      "org_1",
      { report: {} }
    );
    expect(capturePostHogEvent).not.toHaveBeenCalled();
    expect(auditLog).toMatchObject({
      organizationId: "org_1",
      targetId: "survey_1",
      newObject: serializedSurvey,
    });
    expect(await readJson(response)).toEqual({ data: serializedSurvey });
  });

  // ENG-7508: the create-only visibility reaches the operation through the raw HTTP body path, where
  // the v3 request schema is what admits it and nothing else strips it.
  test("forwards a create body's visibility from the raw-input path", async () => {
    await createV3SurveyResponseFromRawInput({
      body: { ...createBody, visibility: "workspace" },
      authentication,
      requestId,
      instance,
    });

    expect(vi.mocked(createV3Survey)).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, visibility: "workspace" }),
      authentication,
      requestId,
      "org_1",
      { report: {} }
    );
  });

  test("answers 201 for a survey that committed when only the work after its commit failed", async () => {
    vi.mocked(createV3Survey).mockRejectedValue(
      new SurveyWriteAfterCommitError(survey, new Error("response alert subscription failed"))
    );
    const auditLog = {} as TV3AuditLog;

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
      auditLog,
    });

    // The survey exists: a 500 here would have the client create a second one on retry.
    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe("/api/v3/surveys/survey_1");
    expect(auditLog).toMatchObject({ targetId: "survey_1" });
  });

  test("still answers a create that failed before committing with its error", async () => {
    vi.mocked(createV3Survey).mockRejectedValue(new V3SurveyInputValidationError([]));

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
  });

  // ENG-7508: a create-only visibility that cannot be honoured. Both refusals happen before any write,
  // and each keeps the code the visibility endpoints use so one client branch covers both paths.
  test("answers a create asking for restricted where the feature is off with 403 visibility_not_enabled", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(new SurveyCreationVisibilityNotEnabledError());

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({
      status: 403,
      code: "visibility_not_enabled",
      detail: "Survey visibility is not enabled for this organization",
    });
  });

  test("answers an ownerless create asking for restricted with 422 visibility_change_not_allowed", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(new SurveyCreationVisibilityNotAllowedError());

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    const body = await readJson(response);
    expect(body).toMatchObject({ status: 422, code: "visibility_change_not_allowed" });
    expect(body.detail).toContain('visibility "workspace"');
    // The change endpoint's detail tells the caller to duplicate the survey; a create has none to
    // duplicate, so that wording must not leak here.
    expect(body.detail).not.toContain("Duplicate it");
  });

  test.each(["template", "import"] as const)(
    "captures survey_created with created_from %s",
    async (createdFrom) => {
      const response = await createV3SurveyResponse({
        body: parsedCreateBody,
        authentication: sessionAuthentication,
        requestId,
        instance,
        createdFrom,
      });

      expect(response.status).toBe(201);
      expect(capturePostHogEvent).toHaveBeenCalledWith(
        "user_1",
        "survey_created",
        {
          survey_id: "survey_1",
          survey_type: "link",
          organization_id: "org_1",
          workspace_id: workspaceId,
          // 0, not 1: a v3 survey has blocks, never legacy questions. The old fixture carried a
          // legacy shape, which is why this used to read 1. See review-followups.md — the
          // question_count property itself is always 0 for v3 creates.
          question_count: 0,
          created_from: createdFrom,
        },
        { organizationId: "org_1", workspaceId }
      );
    }
  );

  test("returns authorization responses from workspace access", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(problemForbidden(requestId, "nope", instance));

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(403);
    expect(vi.mocked(createV3Survey)).not.toHaveBeenCalled();
  });

  test("returns bad requests for invalid raw create input", async () => {
    const response = await createV3SurveyResponseFromRawInput({
      body: { workspaceId, name: "Customer Survey", blocks: [] },
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect(vi.mocked(requireV3WorkspaceAccess)).not.toHaveBeenCalled();
    expect(vi.mocked(createV3Survey)).not.toHaveBeenCalled();
    expect(await readJson(response)).toMatchObject({
      invalid_params: [
        expect.objectContaining({
          name: "blocks",
        }),
      ],
    });
  });

  test("maps validation, shape, permission, missing resource, and database errors", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new V3SurveyReferenceValidationError([{ name: "blocks.0", reason: "Unknown element" }])
    );
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(422);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new V3SurveyUnsupportedShapeError("Unsupported"));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(400);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new V3SurveyCreatePermissionError("No external URLs"));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new ResourceNotFoundError("Workspace", workspaceId));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(403);

    vi.mocked(createV3Survey).mockRejectedValueOnce(new DatabaseError("db down"));
    expect(
      (
        await createV3SurveyResponse({
          body: parsedCreateBody,
          authentication,
          requestId,
          instance,
        })
      ).status
    ).toBe(500);
  });

  test("answers a spent custom CSS budget on create with 429 and its Retry-After", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(new TooManyRequestsError("Slow down", 30));

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
  });

  // ENG-2587. The document passes `ZV3CreateSurveyBody` but fails the survey service's stricter
  // write schema; `executeV3SurveyCreate` catches that with a pre-write parse and throws this typed
  // error. Before the fix there was no branch for it and it landed on the generic 500.
  test("answers an Embedded Data refusal with 400 naming the path (ENG-6930)", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new V3SurveyEmbeddedFieldsError([{ name: "embeddedFields.0.key", reason: "No such library field" }])
    );

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(400);
    expect((await response.json()).invalid_params).toEqual([
      { name: "embeddedFields.0.key", reason: "No such library field" },
    ]);
  });

  test("maps V3SurveyInputValidationError to 422 naming the offending path", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new V3SurveyInputValidationError([{ name: "blocks.0.elements.0.buttonUrl", reason: "Invalid url" }])
    );

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(422);
    expect(await readJson(response)).toMatchObject({
      invalid_params: [expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl" })],
    });
  });

  // The reason the branch above is keyed on the typed error and not on `ValidationError`:
  // `createSurvey` also throws `ValidationError` from work that runs *after* its transaction
  // commits (`subscribeOrganizationMembersToSurveyResponses` -> `updateUser` re-validates the
  // user's stored `notificationSettings` JSON). The survey row exists by then, so answering 4xx
  // would tell the caller nothing was written and invite a duplicate retry — and it would drop a
  // genuine server fault out of 5xx alerting. Those must keep the 500.
  test("keeps a bare ValidationError on the 500 path, so post-commit faults are not reported as 4xx", async () => {
    vi.mocked(createV3Survey).mockRejectedValueOnce(
      new ValidationError("Validation failed: notificationSettings.alertExpected boolean")
    );

    const response = await createV3SurveyResponse({
      body: parsedCreateBody,
      authentication,
      requestId,
      instance,
    });

    expect(response.status).toBe(500);
  });
});
