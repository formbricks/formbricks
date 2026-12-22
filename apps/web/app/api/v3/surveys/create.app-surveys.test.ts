import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  WORKSPACE_FACTS,
  createBody,
  createdSurvey,
  workspaceId,
} from "./__mocks__/create-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { createSurvey, getSurveyWithCustomCss } from "@/lib/survey/service";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { assertWorkspaceSurveyLimit } from "@/lib/survey/visibility/limit";
import { SurveyWriteAfterCommitError } from "@/lib/survey/write-transaction";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import { V3SurveyCreatePermissionError, createV3Survey } from "./create";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { ZV3CreateSurveyBody } from "./schemas";
import { resolveV3ContactsEntitlement } from "./targeting";

describe("createV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.language.upsert).mockImplementation(
      (args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
        const workspaceIdCode = args.where.workspaceId_code;
        if (!workspaceIdCode) {
          throw new Error("Expected workspaceId_code upsert selector");
        }

        return Promise.resolve({
          id: `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
          code: workspaceIdCode.code,
          alias: null,
          workspaceId: workspaceIdCode.workspaceId,
          createdAt: new Date("2026-04-21T10:00:00.000Z"),
          updatedAt: new Date("2026-04-21T10:00:00.000Z"),
        }) as TLanguageUpsertReturn;
      }
    );
    vi.mocked(createSurvey).mockResolvedValue(createdSurvey);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      id: "org_1",
      name: "Organization",
      createdAt: new Date(),
      updatedAt: new Date(),
      billing: {
        limits: { monthly: { responses: 1000 }, workspaces: 1 },
        stripeCustomerId: null,
        usageCycleAnchor: null,
      },
      isAISmartToolsEnabled: false,
      whitelabel: undefined,
    });
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    vi.mocked(getActionClasses).mockResolvedValue([]);
    vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
      resolvedOrganizationId: "org_1",
      isContactsEnabled: true,
    });
    vi.mocked(getSurveyWithCustomCss).mockResolvedValue(createdSurvey);
    vi.mocked(resolveSurveyCreationFacts).mockResolvedValue(WORKSPACE_FACTS);
  });

  describe("app surveys", () => {
    const actionClass = {
      id: "claa1234567890123456789012",
      name: "Checkout Complete",
      description: null,
      type: "code" as const,
      key: "checkout_complete",
      noCodeConfig: null,
      workspaceId,
      createdAt: new Date("2026-04-21T10:00:00.000Z"),
      updatedAt: new Date("2026-04-21T10:00:00.000Z"),
    };

    const appSurveyId = "clsvapp01234567890123456789";
    const appSegment = { id: "clsg1234567890123456789012", filters: [] };
    // `createSurvey` returns the survey BEFORE the private segment is connected (segment: null).
    const createdAppSurvey = {
      ...createdSurvey,
      id: appSurveyId,
      type: "app",
      segment: null,
    } as unknown as TSurvey;
    // `getSurveyWithCustomCss` re-reads it WITH the auto-created segment connected.
    const appSurveyWithSegment = {
      ...createdSurvey,
      id: appSurveyId,
      type: "app",
      segment: appSegment,
    } as unknown as TSurvey;

    beforeEach(() => {
      vi.mocked(createSurvey).mockResolvedValue(createdAppSurvey);
      vi.mocked(getSurveyWithCustomCss).mockResolvedValue(appSurveyWithSegment);
    });

    const attributeFilters = [
      {
        id: "clf01234567890123456789012",
        connector: null,
        resource: {
          id: "clf11234567890123456789012",
          root: { type: "attribute", contactAttributeKey: "plan" },
          qualifier: { operator: "equals" },
          value: "pro",
        },
      },
    ];

    const buildAppBody = (overrides: Record<string, unknown> = {}) =>
      ZV3CreateSurveyBody.parse({
        workspaceId,
        name: "In-App Feedback",
        type: "app",
        defaultLanguage: "en-US",
        blocks: [
          {
            id: "clbk1234567890123456789012",
            name: "Main",
            elements: [
              {
                id: "feedback",
                type: "openText",
                headline: { "en-US": "How is it going?" },
                required: false,
              },
            ],
          },
        ],
        ...overrides,
      });

    test("re-reads an app survey whose work after the commit failed, so its 201 shows what was stored", async () => {
      const cause = new Error("response alert subscription failed");
      vi.mocked(createSurvey).mockRejectedValue(new SurveyWriteAfterCommitError(createdAppSurvey, cause));

      const error = await createV3Survey(buildAppBody(), null, "req_app_1").catch(
        (caught: unknown) => caught
      );

      expect(error).toBeInstanceOf(SurveyWriteAfterCommitError);
      expect((error as SurveyWriteAfterCommitError).result).toBe(appSurveyWithSegment);
      expect((error as SurveyWriteAfterCommitError).cause).toBe(cause);
    });

    test("keeps the committed survey when the re-read after a failed after-commit fails too", async () => {
      vi.mocked(createSurvey).mockRejectedValue(
        new SurveyWriteAfterCommitError(createdAppSurvey, new Error())
      );
      vi.mocked(getSurveyWithCustomCss).mockRejectedValue(new Error("connection reset"));

      const error = await createV3Survey(buildAppBody(), null, "req_app_1").catch(
        (caught: unknown) => caught
      );

      expect((error as SurveyWriteAfterCommitError).result).toBe(createdAppSurvey);
      // Kept, but not silently: the failed re-read is logged.
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "Error", surveyId: createdAppSurvey.id }),
        expect.any(String)
      );
    });

    test("forwards distribution scalars and resolved triggers to createSurvey", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([actionClass]);

      const body = buildAppBody({
        distribution: {
          displayOption: "respondMultiple",
          recontactDays: 7,
          delay: 5,
          triggers: [{ actionClassId: actionClass.id }],
        },
      });

      await createV3Survey(body, null, "req_app_1");

      expect(createSurvey).toHaveBeenCalledWith(
        workspaceId,
        expect.objectContaining({
          type: "app",
          displayOption: "respondMultiple",
          recontactDays: 7,
          delay: 5,
          triggers: [{ actionClass }],
        }),
        {
          creationFacts: WORKSPACE_FACTS,
          privateSegmentFilters: [],
          customCss: null,
          targetingActor: expect.anything(),
        }
      );
      // No targeting filters → empty private segment, no entitlement check.
      expect(resolveV3ContactsEntitlement).not.toHaveBeenCalled();
    });

    test("passes targeting filters into createSurvey and returns the re-read survey", async () => {
      // Targeting is created atomically with the survey's private segment inside createSurvey (one
      // transaction); the re-read then surfaces the connected segment + numeric display fields.
      vi.mocked(getSurveyWithCustomCss).mockResolvedValueOnce({
        ...appSurveyWithSegment,
        segment: { ...appSegment, filters: attributeFilters },
      } as unknown as TSurvey);
      const body = buildAppBody({ targeting: { filters: attributeFilters } });

      const result = await createV3Survey(body, null, "req_app_2", "org_1");

      expect(resolveV3ContactsEntitlement).toHaveBeenCalledWith(workspaceId, "org_1");
      expect(createSurvey).toHaveBeenCalledWith(workspaceId, expect.objectContaining({ type: "app" }), {
        creationFacts: WORKSPACE_FACTS,
        privateSegmentFilters: attributeFilters,
        targetingActor: expect.anything(),
        customCss: null,
      });
      expect(getSurveyWithCustomCss).toHaveBeenCalledWith(appSurveyId);
      expect(result.segment?.filters).toEqual(attributeFilters);
    });

    test("rolls back atomically when createSurvey fails (no partial survey)", async () => {
      // Targeting is written inside createSurvey's transaction, so a failed segment/targeting write
      // rolls the whole create back and surfaces an error instead of leaving a survey behind.
      vi.mocked(createSurvey).mockRejectedValueOnce(new Error("segment write failed"));
      const body = buildAppBody({ targeting: { filters: attributeFilters } });

      await expect(createV3Survey(body, null, "req_app_targeting_fail", "org_1")).rejects.toThrow(
        "segment write failed"
      );
      expect(getSurveyWithCustomCss).not.toHaveBeenCalled();
    });

    test("rejects targeting when contacts are not enabled, before any write", async () => {
      vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
        resolvedOrganizationId: "org_1",
        isContactsEnabled: false,
      });
      const body = buildAppBody({ targeting: { filters: attributeFilters } });

      await expect(createV3Survey(body, null, "req_app_3", "org_1")).rejects.toThrow(
        V3SurveyCreatePermissionError
      );
      expect(createSurvey).not.toHaveBeenCalled();
    });

    test("rejects unknown trigger action class ids", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([]);
      const body = buildAppBody({ distribution: { triggers: [{ actionClassId: actionClass.id }] } });

      await expect(createV3Survey(body, null, "req_app_4")).rejects.toThrow(V3SurveyReferenceValidationError);
      expect(createSurvey).not.toHaveBeenCalled();
    });

    test("rejects duplicate trigger action class ids", async () => {
      vi.mocked(getActionClasses).mockResolvedValue([actionClass]);
      const body = buildAppBody({
        distribution: { triggers: [{ actionClassId: actionClass.id }, { actionClassId: actionClass.id }] },
      });

      await expect(createV3Survey(body, null, "req_app_5")).rejects.toThrow(V3SurveyReferenceValidationError);
      expect(createSurvey).not.toHaveBeenCalled();
    });
  });

  describe("ownership and visibility (ENG-3282)", () => {
    test("resolves the creation facts from the principal and hands them to the service", async () => {
      vi.mocked(resolveSurveyCreationFacts).mockResolvedValueOnce({
        ownerId: "user_1",
        visibility: "restricted",
      });

      await createV3Survey(
        createBody,
        { user: { id: "user_1", email: "user@example.com", name: "User" }, expires: "2026-05-01" },
        "req_facts",
        "org_1"
      );

      expect(resolveSurveyCreationFacts).toHaveBeenCalledWith({
        actor: { type: "user", id: "user_1" },
        organizationId: "org_1",
        requestedVisibility: undefined,
      });
      expect(createSurvey).toHaveBeenCalledWith(workspaceId, expect.anything(), {
        creationFacts: { ownerId: "user_1", visibility: "restricted" },
        privateSegmentFilters: [],
        targetingActor: expect.anything(),
        customCss: null,
      });
    });

    // ENG-7508: `visibility` is accepted on create alone and reaches the creation facts as sent.
    test.each(["workspace", "restricted"] as const)(
      "passes a requested %s visibility to the creation facts",
      async (requestedVisibility) => {
        vi.mocked(resolveSurveyCreationFacts).mockResolvedValueOnce({
          ownerId: "user_1",
          visibility: requestedVisibility,
        });

        await createV3Survey(
          { ...createBody, visibility: requestedVisibility },
          { user: { id: "user_1", email: "user@example.com", name: "User" }, expires: "2026-05-01" },
          "req_visibility",
          "org_1"
        );

        expect(resolveSurveyCreationFacts).toHaveBeenCalledWith({
          actor: { type: "user", id: "user_1" },
          organizationId: "org_1",
          requestedVisibility,
        });
        expect(createSurvey).toHaveBeenCalledWith(
          workspaceId,
          expect.anything(),
          expect.objectContaining({ creationFacts: { ownerId: "user_1", visibility: requestedVisibility } })
        );
      }
    );

    // A refused visibility must land before the language upserts; otherwise a 403/422 would still have
    // written language rows, and the caller would retry against a half-applied create.
    test.each([
      "SurveyCreationVisibilityNotEnabledError",
      "SurveyCreationVisibilityNotAllowedError",
    ] as const)("writes nothing when the creation facts refuse with %s", async (name) => {
      const refusal = new Error(name);
      refusal.name = name;
      vi.mocked(resolveSurveyCreationFacts).mockRejectedValueOnce(refusal);

      await expect(
        createV3Survey(
          { ...createBody, visibility: "restricted" },
          { user: { id: "user_1", email: "user@example.com", name: "User" }, expires: "2026-05-01" },
          "req_visibility_refused",
          "org_1"
        )
      ).rejects.toBe(refusal);

      expect(prisma.language.upsert).not.toHaveBeenCalled();
      expect(createSurvey).not.toHaveBeenCalled();
    });

    test("checks the workspace cap before writing anything", async () => {
      vi.mocked(assertWorkspaceSurveyLimit).mockRejectedValueOnce(new Error("limit"));

      await expect(createV3Survey(createBody, null, "req_cap", "org_1")).rejects.toThrow("limit");
      expect(assertWorkspaceSurveyLimit).toHaveBeenCalledWith(workspaceId);
      expect(prisma.language.upsert).not.toHaveBeenCalled();
      expect(createSurvey).not.toHaveBeenCalled();
    });
  });
});
