import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  currentSurvey,
  readBackUpdatedSurvey,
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
import { V3SurveyArchivedError, V3SurveyStaleError } from "./patch-write-outcomes";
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

  describe("optimistic concurrency (ENG-3069)", () => {
    const expectedUpdatedAt = new Date("2026-04-21T10:00:00.000Z");
    const movedOnAt = new Date("2026-04-21T11:30:00.000Z");

    const rejectWithP2025 = (): void => {
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("no rows", { code: "P2025", clientVersion: "7" })
      );
    };

    test("passes the expected updatedAt into the update's where clause", async () => {
      await patchV3Survey(
        currentSurvey,
        { name: "CAS" },
        { requestId: "req_cas_1", organizationId: "org_1", precondition: { expectedUpdatedAt } }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: currentSurvey.id, archivedAt: null, purgingAt: null, updatedAt: expectedUpdatedAt },
        })
      );
    });

    test("omits updatedAt from the where clause when no precondition is supplied", async () => {
      await patchV3Survey(
        currentSurvey,
        { name: "no CAS" },
        { requestId: "req_cas_2", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: currentSurvey.id, archivedAt: null, purgingAt: null } })
      );
    });

    // ADR 0069: a published survey's earlier texts are derived from the survey as read, so even an
    // unconditional patch writes only onto that revision, and the loser of a race gets the stale 409.
    test("guards a published survey's write with the updatedAt it read when no precondition is supplied", async () => {
      const published = { ...currentSurvey, status: "inProgress" } as typeof currentSurvey;
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({ updatedAt: movedOnAt } as never);

      await expect(
        patchV3Survey(published, { name: "raced" }, { requestId: "req_cas_2b", organizationId: "org_1" })
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "write",
        currentUpdatedAt: movedOnAt,
      });
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: currentSurvey.id,
            archivedAt: null,
            purgingAt: null,
            updatedAt: currentSurvey.updatedAt,
          },
        })
      );
    });

    // The publish computes earlier texts from the draft it read, so a competing publish that landed first
    // must win: this one gets the stale 409 instead of replacing the live texts.
    test("guards a draft's publish with the updatedAt it read when no precondition is supplied", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({ updatedAt: movedOnAt } as never);

      await expect(
        patchV3Survey(
          currentSurvey,
          { status: "inProgress" },
          { requestId: "req_cas_2c", organizationId: "org_1" }
        )
      ).rejects.toMatchObject({ name: "V3SurveyStaleError", detectedAt: "write" });
      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: currentSurvey.id,
            archivedAt: null,
            purgingAt: null,
            updatedAt: currentSurvey.updatedAt,
          },
        })
      );
    });

    test("rejects a stale precondition before attempting the write", async () => {
      const stale = new Date("2026-04-20T09:00:00.000Z");

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "stale" },
          { requestId: "req_cas_3", organizationId: "org_1", precondition: { expectedUpdatedAt: stale } }
        )
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "read",
        expectedUpdatedAt: stale,
        currentUpdatedAt: currentSurvey.updatedAt,
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("takes the precondition from a round-tripped body updatedAt when none is passed explicitly", async () => {
      // The PATCH route's whole promise: GET output is a valid PATCH body, and the echoed `updatedAt`
      // is the compare-and-set. That contract is one `??` in patchV3Survey; every other test here
      // feeds the precondition through the explicit argument, so without this one deleting the
      // fallback would leave the suite green and every round-tripping client silently unguarded.
      await patchV3Survey(
        currentSurvey,
        { name: "CAS from body", updatedAt: "2026-04-21T10:00:00.000Z" },
        { requestId: "req_cas_body_1", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: currentSurvey.id, archivedAt: null, purgingAt: null, updatedAt: expectedUpdatedAt },
        })
      );
    });

    test("rejects a stale round-tripped body updatedAt before attempting the write", async () => {
      const stale = new Date("2026-04-20T09:00:00.000Z");

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "stale from body", updatedAt: stale.toISOString() },
          { requestId: "req_cas_body_2", organizationId: "org_1" }
        )
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "read",
        expectedUpdatedAt: stale,
        currentUpdatedAt: currentSurvey.updatedAt,
      });

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("an explicit precondition wins over the body's updatedAt", async () => {
      // The block endpoints pass it explicitly; a body echo must not be able to weaken it.
      const stale = new Date("2026-04-20T09:00:00.000Z");

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "x", updatedAt: "2026-04-21T10:00:00.000Z" },
          { requestId: "req_cas_body_3", organizationId: "org_1", precondition: { expectedUpdatedAt: stale } }
        )
      ).rejects.toMatchObject({ name: "V3SurveyStaleError", expectedUpdatedAt: stale });
    });

    test("turns a P2025 under a precondition into a stale error carrying the live updatedAt", async () => {
      // The row moved on between the authorized read and the compare-and-set — the race the early
      // check cannot see.
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({ updatedAt: movedOnAt } as never);

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "raced" },
          { requestId: "req_cas_4", organizationId: "org_1", precondition: { expectedUpdatedAt } }
        )
      ).rejects.toMatchObject({
        name: "V3SurveyStaleError",
        detectedAt: "write",
        currentUpdatedAt: movedOnAt,
      });

      expect(prisma.survey.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: currentSurvey.id, workspaceId: currentSurvey.workspaceId },
        })
      );
    });

    test("turns a P2025 into not-found when the survey is actually gone", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue(null);

      await expect(
        patchV3Survey(
          currentSurvey,
          { name: "deleted" },
          { requestId: "req_cas_5", organizationId: "org_1", precondition: { expectedUpdatedAt } }
        )
      ).rejects.toBeInstanceOf(ResourceNotFoundError);
    });

    test("turns a P2025 on a survey archived mid-request into the archived error, precondition or not", async () => {
      // The UPDATE's `where` carries `archivedAt: null`, so an archive that lands after the authorized
      // read misses the row instead of being written straight back to inProgress.
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: currentSurvey.updatedAt,
        archivedAt: new Date("2026-04-21T10:30:00.000Z"),
      } as never);

      await expect(
        patchV3Survey(currentSurvey, { name: "x" }, { requestId: "req_cas_6", organizationId: "org_1" })
      ).rejects.toBeInstanceOf(V3SurveyArchivedError);
    });

    test("adds no updatedAt guard to an unconditional write without targeting", async () => {
      await patchV3Survey(
        currentSurvey,
        { name: "x" },
        { requestId: "req_cas_plain", organizationId: "org_1" }
      );

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: currentSurvey.id, archivedAt: null, purgingAt: null } })
      );
    });

    test("keeps a P2025 on a live, unarchived, unconditional row a database error", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        updatedAt: currentSurvey.updatedAt,
        archivedAt: null,
      } as never);

      await expect(
        patchV3Survey(currentSurvey, { name: "x" }, { requestId: "req_cas_7", organizationId: "org_1" })
      ).rejects.toBeInstanceOf(DatabaseError);
    });

    // ENG-7803: a survey being deleted keeps the upload elements its delete reads flat file keys by.
    test("answers a P2025 on a survey being deleted as not found", async () => {
      rejectWithP2025();
      vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValue({
        updatedAt: currentSurvey.updatedAt,
        archivedAt: null,
        purgingAt: new Date(),
      });

      await expect(
        patchV3Survey(currentSurvey, { name: "x" }, { requestId: "req_cas_8", organizationId: "org_1" })
      ).rejects.toBeInstanceOf(ResourceNotFoundError);
    });

    test("V3SurveyStaleError carries both timestamps for the 409 body", () => {
      const err = new V3SurveyStaleError(expectedUpdatedAt, movedOnAt, "write");
      expect(err.name).toBe("V3SurveyStaleError");
      expect(err.expectedUpdatedAt).toBe(expectedUpdatedAt);
      expect(err.currentUpdatedAt).toBe(movedOnAt);
    });
  });
});
