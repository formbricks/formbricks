import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  createBody,
  currentSurvey,
  readBackUpdatedSurvey,
  workspaceId,
} from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { patchV3Survey } from "./patch-entry";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { ZV3CreateSurveyBody } from "./schemas";
import { areV3SurveyTargetingFiltersEqual, resolveV3ContactsEntitlement } from "./targeting";
import { V3SurveyWritePermissionError } from "./write-permissions";

const createExternalCtaBlock = () => ({
  ...createBody.blocks[0],
  elements: [
    {
      id: "external_cta",
      type: "cta" as const,
      headline: { "en-US": "Continue" },
      required: false,
      buttonExternal: true,
      buttonUrl: "https://example.com",
      ctaButtonLabel: { "en-US": "Open" },
    },
  ],
});

describe("patchV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The survey's segment sits in the workspace's own directory unless a test says otherwise.
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
    vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
    vi.mocked(prisma.language.upsert).mockImplementation(
      (args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
        const workspaceIdCode = args.where.workspaceId_code;
        if (!workspaceIdCode) {
          throw new Error("Expected workspaceId_code upsert selector");
        }

        return Promise.resolve({
          id:
            workspaceIdCode.code === "en-US"
              ? "cllangenus000000000000000"
              : `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
          code: workspaceIdCode.code,
          alias: null,
          workspaceId: workspaceIdCode.workspaceId,
          createdAt: new Date("2026-04-21T10:00:00.000Z"),
          updatedAt: new Date("2026-04-21T10:00:00.000Z"),
        }) as TLanguageUpsertReturn;
      }
    );
    vi.mocked(prisma.survey.update).mockImplementation(
      (): TSurveyUpdateReturn => Promise.resolve({ id: currentSurvey.id }) as unknown as TSurveyUpdateReturn
    );
    vi.mocked(prisma.survey.findUniqueOrThrow).mockImplementation((() =>
      Promise.resolve(
        readBackUpdatedSurvey(vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data)
      )) as unknown as typeof prisma.survey.findUniqueOrThrow);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    // ENG-1837: the patch reconciles the EmbeddedData rows in the same transaction as the survey
    // write, so the models that reconcile touches have to answer. Left as the real reconcile rather
    // than a module mock, so these tests keep proving it runs through the transaction's client.
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.surveyEmbeddedData.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.surveyEmbeddedData.create).mockResolvedValue({} as never);
    vi.mocked(prisma.embeddedData.create).mockResolvedValue({ id: "ed_1" } as never);
    vi.mocked(prisma.embeddedData.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.embeddedData.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(normalizeSurveyScheduling).mockImplementation(({ closeOn, publishOn }) => ({
      closeOn,
      publishOn,
    }));
    vi.mocked(isSurveySchedulingDue).mockReturnValue(false);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 0,
      surveyUpdated: false,
    });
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
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getActionClasses).mockResolvedValue([]);
    vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
      resolvedOrganizationId: "org_1",
      isContactsEnabled: true,
    });
    vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(true);
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
  });

  test("throws not found when schedule reconciliation updates a survey that cannot be refetched", async () => {
    vi.mocked(isSurveySchedulingDue).mockReturnValue(true);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 1,
      publishedCount: 0,
      surveyUpdated: true,
    });
    vi.mocked(prisma.survey.findUnique).mockResolvedValueOnce(null);

    await expect(
      patchV3Survey(
        currentSurvey,
        { name: "Updated Feedback" },
        { requestId: "req_1", organizationId: "org_1" }
      )
    ).rejects.toThrow(ResourceNotFoundError);
  });

  test("maps Prisma persistence errors to database errors", async () => {
    // Any code but P2025, which the compare-and-set now resolves by re-reading the row.
    vi.mocked(prisma.survey.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Survey update failed", {
        code: "P2002",
        clientVersion: "test",
      })
    );

    await expect(
      patchV3Survey(
        currentSurvey,
        { name: "Updated Feedback" },
        { requestId: "req_1", organizationId: "org_1" }
      )
    ).rejects.toThrow(DatabaseError);
  });

  test("rethrows unknown persistence errors", async () => {
    const unknownError = new Error("unexpected persistence failure");
    vi.mocked(prisma.survey.update).mockRejectedValueOnce(unknownError);

    await expect(
      patchV3Survey(
        currentSurvey,
        { name: "Updated Feedback" },
        { requestId: "req_1", organizationId: "org_1" }
      )
    ).rejects.toBe(unknownError);
  });

  test("rejects invalid media URLs before updating the survey", async () => {
    await expect(
      patchV3Survey(
        currentSurvey,
        {
          blocks: [
            {
              id: "clbk1234567890123456789012",
              name: "Main Block",
              elements: [
                {
                  id: "satisfaction",
                  type: "openText",
                  headline: { "en-US": "What should we improve?" },
                  required: true,
                  videoUrl: "https://evil.example.com/not-a-video",
                },
              ],
            },
          ],
        },
        { requestId: "req_media", organizationId: "org_1" }
      )
    ).rejects.toThrow(V3SurveyReferenceValidationError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  describe("typed Embedded Data (ENG-6930)", () => {
    const planTierRow = {
      id: "clplantier00000000000000001",
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: true,
    };

    beforeEach(() => {
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([planTierRow] as never);
    });

    test("writes embeddedFields as rows: a library field linked by key, a local one created", async () => {
      await patchV3Survey(currentSurvey, {
        embeddedFields: [
          { key: "plan_tier" },
          { name: "region", source: "ingested", dataType: "string", defaultValue: "emea", locked: true },
        ],
      });

      // The library field is linked, never copied: its row is the workspace's.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ storageKey: "plan_tier", embeddedDataId: planTierRow.id }),
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledTimes(1);
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ key: null, name: "region", defaultValue: "emea", locked: true }),
        })
      );
      // The legacy columns written beside the rows are derived from them.
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { variables: [], hiddenFields: { enabled: true, fieldIds: ["plan_tier", "region"] } },
        })
      );
    });

    test("refuses a library key the workspace does not have, at its path, and writes nothing", async () => {
      await expect(
        patchV3Survey(currentSurvey, { embeddedFields: [{ key: "churn_risk" }] })
      ).rejects.toMatchObject({
        name: "V3SurveyEmbeddedFieldsError",
        invalidParams: [expect.objectContaining({ name: "embeddedFields.0.key" })],
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses a key the caller sent beside a library key, at its path, and writes nothing", async () => {
      await expect(
        patchV3Survey(currentSurvey, { embeddedFields: [{ key: "plan_tier", foo: 1 }] })
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ name: "embeddedFields.0.foo" })],
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses both formats when they disagree, and writes nothing", async () => {
      await expect(
        patchV3Survey(currentSurvey, {
          embeddedFields: [{ key: "plan_tier" }],
          hiddenFields: { enabled: true, fieldIds: ["plan"] },
        })
      ).rejects.toMatchObject({
        name: "V3SurveyEmbeddedFieldsError",
        invalidParams: [
          expect.objectContaining({ name: "hiddenFields.fieldIds.0" }),
          expect.objectContaining({ name: "embeddedFields.0" }),
        ],
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("keeps the legacy-only write exactly as before: no library lookup, no typed rows", async () => {
      await patchV3Survey(currentSurvey, { hiddenFields: { enabled: true, fieldIds: ["utm_source"] } });

      expect(prisma.embeddedData.findMany).not.toHaveBeenCalled();
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ name: "utm_source", locked: false }) })
      );
    });
  });

  test("rejects invalid patch documents before updating", async () => {
    await expect(
      patchV3Survey(currentSurvey, {
        defaultLanguage: "de-DE",
      })
    ).rejects.toThrow(V3SurveyReferenceValidationError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("allows patching unrelated fields when existing external URLs are unchanged", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);
    const externalUrlBody = ZV3CreateSurveyBody.parse({
      workspaceId,
      name: "Product Feedback",
      defaultLanguage: "en-US",
      blocks: [createExternalCtaBlock()],
      endings: [
        {
          id: "clen1234567890123456789012",
          type: "endScreen",
          headline: { "en-US": "Thanks" },
          buttonLabel: { "en-US": "Open" },
          buttonLink: "https://example.com",
        },
      ],
    });
    const currentSurveyWithExternalUrls = {
      ...currentSurvey,
      blocks: externalUrlBody.blocks,
      endings: externalUrlBody.endings,
    };

    await patchV3Survey(
      currentSurveyWithExternalUrls,
      { name: "Renamed Feedback" },
      { requestId: "req_2", organizationId: "org_1" }
    );

    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Renamed Feedback",
          blocks: externalUrlBody.blocks,
          endings: externalUrlBody.endings,
        }),
      })
    );
  });

  test("reuses external URL permission checks for patched survey documents", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);

    await expect(
      patchV3Survey(
        currentSurvey,
        {
          blocks: [createExternalCtaBlock()],
        },
        { requestId: "req_2", organizationId: "org_1" }
      )
    ).rejects.toThrow(V3SurveyWritePermissionError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("reuses external URL permission checks for patched redirect endings", async () => {
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(false);

    await expect(
      patchV3Survey(
        currentSurvey,
        {
          endings: [
            {
              id: "clen1234567890123456789012",
              type: "redirectToUrl",
              url: "https://example.com/next",
            },
          ],
        },
        { requestId: "req_2", organizationId: "org_1" }
      )
    ).rejects.toThrow(V3SurveyWritePermissionError);

    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("fails closed when external URL permissions cannot resolve an organization", async () => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue(null);

    await expect(
      patchV3Survey(
        currentSurvey,
        {
          blocks: [createExternalCtaBlock()],
        },
        { requestId: "req_2" }
      )
    ).rejects.toThrow(`Unable to verify external URL permissions for workspaceId: ${workspaceId}`);

    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });
});
