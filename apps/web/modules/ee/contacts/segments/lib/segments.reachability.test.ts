import { directoryId } from "./__mocks__/segments-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import {
  ALL_SEGMENT_SURVEY_REFS,
  getExistingWorkspaceSurveyIds,
  getSurveyWorkspaceIdMap,
  hasReachablePrivateSegment,
} from "./segments";

/** The ids a batched survey lookup asks for (`where: { id: { in } }`). */
const idsIn = (args: unknown) => (args as { where: { id: { in: string[] } } }).where.id.in;

describe("Segment Service Tests", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
  });

  describe("hasReachablePrivateSegment (ENG-7756)", () => {
    const workspaceId = "workspace-1";
    const targetDirectoryId = "directory-1";
    // The write's own directory; and the organization's directoryless private segments, which join it with
    // their ids when their workspace does. A write into a workspace with no directory counts every
    // directory of the organization instead, since the workspace may join one, bringing the nesting segment.
    const expectedQuery = (segmentIds: string[], contactDirectoryId: string | null) => ({
      where: {
        id: { in: segmentIds },
        isPrivate: true,
        OR: [
          contactDirectoryId
            ? { directoryId: contactDirectoryId }
            : { directory: { organization: { workspaces: { some: { id: workspaceId } } } } },
          { directoryId: null, workspace: { organization: { workspaces: { some: { id: workspaceId } } } } },
        ],
      },
      select: { id: true },
    });

    test("finds a private segment another workspace's survey owns, in one query", async () => {
      vi.mocked(prisma.segment.findFirst, { partial: true }).mockResolvedValue({ id: "segment-1" });

      await expect(
        hasReachablePrivateSegment(["segment-1", "segment-2"], workspaceId, targetDirectoryId)
      ).resolves.toBe(true);
      expect(prisma.segment.findFirst).toHaveBeenCalledTimes(1);
      expect(prisma.segment.findFirst).toHaveBeenCalledWith(
        expectedQuery(["segment-1", "segment-2"], targetDirectoryId)
      );
    });

    test("answers no when none of the ids is such a private segment", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);

      await expect(hasReachablePrivateSegment(["segment-1"], workspaceId, targetDirectoryId)).resolves.toBe(
        false
      );
      expect(prisma.segment.findFirst).toHaveBeenCalledWith(expectedQuery(["segment-1"], targetDirectoryId));
    });

    test("reads every directory of the organization while the write stays in a workspace with none", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);

      await expect(hasReachablePrivateSegment(["segment-1"], workspaceId, null)).resolves.toBe(false);
      expect(prisma.segment.findFirst).toHaveBeenCalledWith(expectedQuery(["segment-1"], null));
    });

    test("reads only through the caller's transaction client", async () => {
      const findFirst = vi.fn().mockResolvedValue(null);
      const client = { segment: { findFirst } } as unknown as Prisma.TransactionClient;

      await expect(
        hasReachablePrivateSegment(["segment-1"], workspaceId, targetDirectoryId, client)
      ).resolves.toBe(false);
      expect(findFirst).toHaveBeenCalledWith(expectedQuery(["segment-1"], targetDirectoryId));
      expect(prisma.segment.findFirst).not.toHaveBeenCalled();
      expect(getWorkspaceContactDirectory).not.toHaveBeenCalled();
    });

    test("maps a Prisma failure to DatabaseError", async () => {
      vi.mocked(prisma.segment.findFirst).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("boom", { code: "P1", clientVersion: "5" })
      );

      await expect(hasReachablePrivateSegment(["segment-1"], workspaceId, targetDirectoryId)).rejects.toThrow(
        DatabaseError
      );
    });
  });

  describe("getSurveyWorkspaceIdMap", () => {
    test("builds an id→workspaceId map, selecting only id and workspaceId", async () => {
      vi.mocked(prisma.survey.findMany).mockResolvedValue([
        { id: "survey1", workspaceId: "ws-a" },
        { id: "survey2", workspaceId: "ws-b" },
      ] as Awaited<ReturnType<typeof prisma.survey.findMany>>);

      const result = await getSurveyWorkspaceIdMap(["survey1", "survey2"]);

      expect(result).toEqual(
        new Map([
          ["survey1", "ws-a"],
          ["survey2", "ws-b"],
        ])
      );
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["survey1", "survey2"] } },
        select: { id: true, workspaceId: true },
      });
    });

    test("returns an empty map when no surveys match", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([]);

      const result = await getSurveyWorkspaceIdMap(["missing"]);

      expect(result.size).toBe(0);
    });

    test("short-circuits to an empty map without querying when no ids are given", async () => {
      const result = await getSurveyWorkspaceIdMap([]);

      expect(result.size).toBe(0);
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });

    test("deduplicates ids before querying", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([
        { id: "survey1", workspaceId: "ws-a" },
      ]);

      const result = await getSurveyWorkspaceIdMap(["survey1", "survey1", "survey1"]);

      expect(result).toEqual(new Map([["survey1", "ws-a"]]));
      expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["survey1"] } },
        select: { id: true, workspaceId: true },
      });
    });

    test("splits an oversized id list into bounded batches and merges the results", async () => {
      const surveyIds = Array.from({ length: 450 }, (_, index) => `survey_${index}`);
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockImplementation((args) =>
        Promise.resolve(idsIn(args).map((id: string) => ({ id, workspaceId: "ws-a" })))
      );

      const result = await getSurveyWorkspaceIdMap(surveyIds);

      // 450 ids at a batch size of 200 -> 200 / 200 / 50, every id still present in the merged map.
      const batchSizes = vi.mocked(prisma.survey.findMany).mock.calls.map(([args]) => idsIn(args).length);
      expect(batchSizes).toEqual([200, 200, 50]);
      expect(result.size).toBe(450);
      expect(result.get("survey_0")).toBe("ws-a");
      expect(result.get("survey_449")).toBe("ws-a");
    });
  });

  describe("getExistingWorkspaceSurveyIds", () => {
    test("returns only the referenced ids that belong to the workspace, scoped by workspaceId", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([
        { id: "survey_known" },
      ]);

      const result = await getExistingWorkspaceSurveyIds(
        "ws_1",
        ["survey_known", "survey_foreign"],
        ALL_SEGMENT_SURVEY_REFS
      );

      expect(result).toEqual(new Set(["survey_known"]));
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws_1", id: { in: ["survey_known", "survey_foreign"] } },
        select: { id: true },
      });
    });

    test("narrows the lookup to the caller's visible surveys when given a clause (ENG-3282)", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([]);
      const visible: Prisma.SurveyWhereInput = { OR: [{ visibility: "workspace" }, { ownerId: "user_1" }] };

      await getExistingWorkspaceSurveyIds("ws_1", ["survey_restricted"], visible);

      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws_1", id: { in: ["survey_restricted"] }, AND: [visible] },
        select: { id: true },
      });
    });

    test("reads through a transaction it is given (ENG-7797)", async () => {
      const tx = { survey: { findMany: vi.fn().mockResolvedValue([{ id: "survey_known" }]) } };

      await expect(
        getExistingWorkspaceSurveyIds(
          "ws_tx",
          ["survey_known"],
          ALL_SEGMENT_SURVEY_REFS,
          tx as unknown as Prisma.TransactionClient
        )
      ).resolves.toEqual(new Set(["survey_known"]));
      expect(tx.survey.findMany).toHaveBeenCalledOnce();
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });

    test("short-circuits to an empty set without querying when no ids are given", async () => {
      const result = await getExistingWorkspaceSurveyIds("ws_1", [], ALL_SEGMENT_SURVEY_REFS);

      expect(result.size).toBe(0);
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });

    test("deduplicates ids before querying", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([{ id: "survey1" }]);

      const result = await getExistingWorkspaceSurveyIds(
        "ws_1",
        ["survey1", "survey1", "survey1"],
        ALL_SEGMENT_SURVEY_REFS
      );

      expect(result).toEqual(new Set(["survey1"]));
      expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: { workspaceId: "ws_1", id: { in: ["survey1"] } },
        select: { id: true },
      });
    });

    test("splits an oversized id list into bounded batches and still returns only the found subset", async () => {
      const surveyIds = Array.from({ length: 450 }, (_, index) => `survey_${index}`);
      // survey_449 (last batch) is foreign/unknown — everything else belongs to the workspace.
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockImplementation((args) =>
        Promise.resolve(
          idsIn(args)
            .filter((id: string) => id !== "survey_449")
            .map((id: string) => ({ id }))
        )
      );

      const result = await getExistingWorkspaceSurveyIds("ws_1", surveyIds, ALL_SEGMENT_SURVEY_REFS);

      // 450 ids at a batch size of 200 -> 200 / 200 / 50, each query scoped to the workspace.
      const batchSizes = vi.mocked(prisma.survey.findMany).mock.calls.map(([args]) => idsIn(args).length);
      expect(batchSizes).toEqual([200, 200, 50]);
      for (const [args] of vi.mocked(prisma.survey.findMany).mock.calls) {
        expect(args).toHaveProperty("where.workspaceId", "ws_1");
      }
      expect(result.size).toBe(449);
      expect(result.has("survey_0")).toBe(true);
      expect(result.has("survey_449")).toBe(false);
    });
  });
});
