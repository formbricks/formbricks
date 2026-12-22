import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  currentSurvey,
  readBackUpdatedSurvey,
  workspaceId,
} from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { cache } from "@/lib/cache";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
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
import { V3SurveyBrandKitChangedError } from "./patch-write-outcomes";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import { ZV3CreateSurveyBody } from "./schemas";
import { areV3SurveyTargetingFiltersEqual, resolveV3ContactsEntitlement } from "./targeting";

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

  test("patches a name-only payload through v3 persistence", async () => {
    await patchV3Survey(
      currentSurvey,
      { name: "Start from scratch (MCP QA test renamed)" },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: currentSurvey.id, archivedAt: null, purgingAt: null },
        data: expect.objectContaining({
          name: "Start from scratch (MCP QA test renamed)",
          metadata: currentSurvey.metadata,
        }),
      })
    );
  });

  describe("date order lock (ENG-3944)", () => {
    const dateBlock = (format: string) => ({
      id: "clbk1234567890123456789012",
      name: "Main Block",
      elements: [{ id: "birthday", type: "date", headline: { "en-US": "Birthday" }, required: true, format }],
    });
    const surveyWithDate = {
      ...currentSurvey,
      blocks: ZV3CreateSurveyBody.parse({
        workspaceId,
        name: "Product Feedback",
        defaultLanguage: "en-US",
        metadata: { title: { "en-US": "Product Feedback" } },
        blocks: [dateBlock("M-d-y")],
      }).blocks,
    };

    test("refuses a new date order once the survey has a response", async () => {
      vi.mocked(prisma.response.findFirst, { partial: true }).mockResolvedValueOnce({ id: "resp_1" });

      const patch = patchV3Survey(
        surveyWithDate,
        { blocks: [dateBlock("d-M-y")] },
        { requestId: "req_date", organizationId: "org_1" }
      );

      await expect(patch).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
      await expect(patch).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ code: "immutable_date_format" })],
      });
      expect(prisma.response.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { surveyId: surveyWithDate.id } })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("reads the responses through the caller's transaction", async () => {
      const txFindFirst = vi.fn().mockResolvedValue({ id: "resp_tx" });
      const tx = { ...prisma, response: { findFirst: txFindFirst } } as unknown as Prisma.TransactionClient;

      await expect(
        patchV3Survey(
          surveyWithDate,
          { blocks: [dateBlock("d-M-y")] },
          { requestId: "req_date", organizationId: "org_1", transaction: { tx, afterCommit: vi.fn() } }
        )
      ).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);

      expect(txFindFirst).toHaveBeenCalledTimes(1);
      expect(prisma.response.findFirst).not.toHaveBeenCalled();
    });

    test("does not read responses for a patch without blocks", async () => {
      await patchV3Survey(
        surveyWithDate,
        { name: "Renamed" },
        { requestId: "req_date", organizationId: "org_1" }
      );

      expect(prisma.response.findFirst).not.toHaveBeenCalled();
    });
  });

  describe("brand kit (ENG-7670)", () => {
    const actor = { type: "apiKey", id: "clkey00000000000000000001" } as const;
    const storedKitId = "clkit00000000000000000001";
    const aegKitId = "clkit00000000000000000002";
    const surveyOnKit = { ...currentSurvey, brandKitId: storedKitId } as TSurvey;

    test("moves the survey to a kit usable in its workspace and drops the workspace's cached state", async () => {
      vi.mocked(cache.del).mockResolvedValue({ ok: true, data: undefined });

      await patchV3Survey(surveyOnKit, { brandKitId: aegKitId }, { organizationId: "org_1", actor });

      expect(assertCanUseBrandKit).toHaveBeenCalledWith({ actor, brandKitId: aegKitId, workspaceId });
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ brandKit: { connect: { id: aegKitId } } }),
        })
      );
      expect(cache.del).toHaveBeenCalledWith([
        `fb:env:${workspaceId}:state`,
        `fb:env:${workspaceId}:targeting`,
      ]);
    });

    // ENG-7661: a kit answers 403/404 as other resources do, not 422.
    test.each([
      ["not available in the survey's workspace", new AuthorizationError("not available"), "not_available"],
      ["unknown or of another organization", new ResourceNotFoundError("BrandKit", aegKitId), "not_found"],
    ])("a kit %s is refused as not usable, and nothing is written", async (_case, error, reason) => {
      vi.mocked(assertCanUseBrandKit).mockRejectedValue(error);

      const patch = patchV3Survey(surveyOnKit, { brandKitId: aegKitId }, { organizationId: "org_1", actor });

      await expect(patch).rejects.toBeInstanceOf(BrandKitNotUsableError);
      await expect(patch).rejects.toMatchObject({ reason, brandKitId: aegKitId });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("without an actor a kit change is refused", async () => {
      await expect(
        patchV3Survey(surveyOnKit, { brandKitId: aegKitId }, { organizationId: "org_1" })
      ).rejects.toBeInstanceOf(BrandKitNotUsableError);
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("sending the stored kit back is no change and needs no check", async () => {
      await patchV3Survey(
        surveyOnKit,
        { brandKitId: storedKitId, name: "Renamed" },
        { organizationId: "org_1", actor }
      );

      expect(assertCanUseBrandKit).not.toHaveBeenCalled();
      const data = vi.mocked(prisma.survey.update).mock.calls[0]?.[0].data;
      expect(data).not.toHaveProperty("brandKit");
      expect(data).toMatchObject({ name: "Renamed" });
      // The kept kit is the one the write lands on: another save that moved the survey makes it miss.
      expect(vi.mocked(prisma.survey.update).mock.calls[0]?.[0].where).toMatchObject({
        brandKitId: storedKitId,
      });
    });

    test("a patch that sends no kit doesn't hold the write to one", async () => {
      await patchV3Survey(surveyOnKit, { name: "Renamed" }, { organizationId: "org_1", actor });

      expect(vi.mocked(prisma.survey.update).mock.calls[0]?.[0].where).not.toHaveProperty("brandKitId");
    });

    test("answers a survey moved to another kit after the read with a conflict, not the other kit", async () => {
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: surveyOnKit.updatedAt,
        archivedAt: null,
        segmentId: null,
        brandKitId: aegKitId,
      } as never);

      await expect(
        patchV3Survey(surveyOnKit, { brandKitId: storedKitId }, { organizationId: "org_1", actor })
      ).rejects.toBeInstanceOf(V3SurveyBrandKitChangedError);
    });

    test("a malformed kit id is refused before anything else", async () => {
      await expect(
        patchV3Survey(surveyOnKit, { brandKitId: "not-a-kit" }, { organizationId: "org_1", actor })
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ name: "brandKitId" })],
      });
      expect(assertCanUseBrandKit).not.toHaveBeenCalled();
    });
  });

  test("writes a patched language setting and keeps the omitted one as stored", async () => {
    await patchV3Survey(
      { ...currentSurvey, showLanguageSwitch: true, autoSelectLanguage: null },
      { autoSelectLanguage: true },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ showLanguageSwitch: true, autoSelectLanguage: true }),
      })
    );
  });

  test("clears a stored language setting when the patch sets it to null", async () => {
    await patchV3Survey(
      { ...currentSurvey, autoSelectLanguage: true },
      { autoSelectLanguage: null },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ autoSelectLanguage: null }) })
    );
  });

  test("writes compatible legacy columns and returns the survey read back after the reconcile", async () => {
    await patchV3Survey(
      currentSurvey,
      { hiddenFields: { enabled: true, fieldIds: ["utm_source"] } },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hiddenFields: { enabled: true, fieldIds: ["utm_source"] } }),
      })
    );
    expect(vi.mocked(prisma.survey.findUniqueOrThrow).mock.invocationCallOrder[0]).toBeGreaterThan(
      vi.mocked(prisma.surveyEmbeddedData.create).mock.invocationCallOrder[0]
    );
  });

  /**
   * ENG-1837 made the EmbeddedData tables the read source of truth for definitions, so a patch that
   * moves `variables` / `hiddenFields` has to reconcile the rows in the same transaction — otherwise
   * recall, the logic engine, export columns and the response filters keep reading the pre-patch set.
   * v3 patch is the one write path that did not do this.
   */
  // ENG-6783: PATCH, the block routes and the MCP tools all end in patchV3Survey, so one test here
  // proves the lock stops the write for all of them (the cases live in prepare.test.ts).
  describe("published lock (ENG-6783)", () => {
    const publishedWithCode = {
      ...currentSurvey,
      status: "inProgress",
      blocks: currentSurvey.blocks.map((block) => ({
        ...block,
        elements: block.elements.map((element) => ({ ...element, code: "feedback" })),
      })),
    } as unknown as TSurvey;

    test("refuses to change a question code and does not write", async () => {
      const input = {
        blocks: [
          {
            id: publishedWithCode.blocks[0].id,
            name: "Main Block",
            elements: [
              {
                id: "satisfaction",
                type: "openText",
                headline: { "en-US": "What should we improve?" },
                required: true,
                code: "renamed",
              },
            ],
          },
        ],
      };

      await expect(
        patchV3Survey(publishedWithCode, input, { requestId: "req_lock_1", organizationId: "org_1" })
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ code: "immutable_question_code" })],
      });
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });
});
