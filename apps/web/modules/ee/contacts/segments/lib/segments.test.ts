import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import {
  TBaseFilter,
  TBaseFilters,
  TEvaluateSegmentUserData,
  TSegment,
  TSegmentCreateInput,
  TSegmentUpdateInput,
} from "@formbricks/types/segment";
import { getSurvey } from "@/lib/survey/service";
import { validateInputs } from "@/lib/utils/validate";
import {
  ContactDirectoryMissingError,
  getWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { compareValues, evaluateSegment } from "./evaluate-segment";
import { SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE, SegmentSurveysChangedError } from "./segment-errors";
import {
  ALL_SEGMENT_SURVEY_REFS,
  PrismaSegment,
  type TSegmentWithDirectory,
  cloneSegment,
  createSegment,
  deleteSegment,
  getExistingWorkspaceSurveyIds,
  getOtherWorkspaceSurveyIds,
  getPrivateSegmentFilters,
  getRestrictedSurveyIds,
  getSegment,
  getSegmentInWorkspace,
  getSegments,
  getSegmentsByAttributeKey,
  getSegmentsByIds,
  getSurveyIdsTargetedThroughNesting,
  getSurveyWorkspaceIdMap,
  getVisibleFilterSurveyIds,
  hasReachablePrivateSegment,
  redactSegmentsForViewer,
  redactSurveySegmentForViewer,
  resetSegmentInSurvey,
  selectSegment,
  transformPrismaSegment,
  updateSegment,
} from "./segments";

/** The ids a batched survey lookup asks for (`where: { id: { in } }`). */
const idsIn = (args: unknown) => (args as { where: { id: { in: string[] } } }).where.id.in;

// Mock dependencies
vi.mock("@formbricks/database", () => ({
  prisma: {
    segment: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
      findFirst: vi.fn(),
    },
    survey: {
      update: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    $transaction: vi.fn((callback: (tx: unknown) => unknown) => callback(prisma)), // Mock transaction to execute the callback
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>();
  const getWorkspaceContactDirectory = vi.fn<typeof actual.getWorkspaceContactDirectory>();
  return {
    ...actual,
    getWorkspaceContactDirectory,
    getWorkspaceContactDirectoryId: async (id: string) =>
      (await getWorkspaceContactDirectory(id))?.id ?? null,
    requireWorkspaceContactDirectory: async (id: string) => {
      const directory = await getWorkspaceContactDirectory(id);
      if (!directory) throw new actual.ContactDirectoryMissingError();
      return directory;
    },
    // A copy is inserted under the workspace's lock; here in the mocked transaction, with the directory
    // `getWorkspaceContactDirectory` answers, refused like the real one when it isn't the expected one.
    // The transaction is the real boundary: a unique clash rejects out of it, so a retry has to open a
    // new one (`segments.test.ts` "retries a private upsert once").
    withWorkspaceDirectory: async (
      id: string,
      write: (tx: unknown, directory: unknown) => Promise<unknown>,
      options?: { expectedDirectoryId?: string }
    ) => {
      const directory = await getWorkspaceContactDirectory(id);
      if (!directory || (options?.expectedDirectoryId && directory.id !== options.expectedDirectoryId)) {
        throw new actual.ContactDirectoryMissingError();
      }
      const { prisma } = await import("@formbricks/database");
      return prisma.$transaction((tx) => write(tx, directory));
    },
    lockWorkspaceDirectory: async (_tx: unknown, id: string) => getWorkspaceContactDirectory(id),
  };
});

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(() => true), // Assume validation passes
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

// Helper data
const workspaceId = "workspace-id-mock";
const directoryId = "directory-id-mock";
const segmentId = "test-segment-id";
const surveyId = "test-survey-id";
const attributeKey = "email";

const mockSegmentPrisma = {
  id: segmentId,
  createdAt: new Date(),
  updatedAt: new Date(),
  title: "Test Segment",
  description: "This is a test segment",
  workspaceId,
  directoryId,
  filters: [],
  isPrivate: false,
  surveys: [{ id: surveyId, name: "Test Survey", status: "inProgress" }],
};

// An attribute filter the segment types accept, under the given filter id.
const planFilter = (id: string): TBaseFilter => ({
  id,
  connector: null,
  resource: {
    id: createId(),
    root: { type: "attribute", contactAttributeKey: "plan" },
    qualifier: { operator: "equals" },
    value: "premium",
  },
});

const mockSegment: TSegmentWithDirectory = {
  ...mockSegmentPrisma,
  surveys: [surveyId],
  activeSurveys: [{ id: surveyId, name: "Test Survey" }],
  inactiveSurveys: [],
};

const mockSegmentCreateInput = {
  workspaceId,
  title: "New Segment",
  isPrivate: false,
  filters: [],
} as unknown as TSegmentCreateInput;

const mockSurvey = {
  id: surveyId,
  workspaceId,
  name: "Test Survey",
  status: "inProgress",
};

describe("Segment Service Tests", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
  });

  describe("transformPrismaSegment", () => {
    test("should transform Prisma segment to TSegment", () => {
      const transformed = transformPrismaSegment(mockSegmentPrisma as unknown as PrismaSegment);
      expect(transformed).toEqual(mockSegment);
    });
  });

  describe("getSegment", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    test("should return a segment successfully", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      const segment = await getSegment(segmentId);
      expect(segment).toEqual(mockSegment);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
      expect(validateInputs).toHaveBeenCalledWith([segmentId, expect.any(Object)]);
    });

    test("should throw ResourceNotFoundError if segment not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(null);
      await expect(getSegment(segmentId)).rejects.toThrow(ResourceNotFoundError);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
    });

    test("should throw DatabaseError on Prisma error", async () => {
      vi.mocked(prisma.segment.findUnique).mockRejectedValue(new Error("DB error"));
      await expect(getSegment(segmentId)).rejects.toThrow(Error);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
    });
  });

  describe("getSegments", () => {
    // Decision 24: the directory's shared segments, whichever workspace made them, and the workspace's
    // own private ones. Another workspace's private segments are its surveys' own filters.
    const workspaceSegmentsWhere = {
      directoryId,
      OR: [{ isPrivate: false }, { workspaceId: "workspace-id-mock" }],
    };

    test("should return the shared segments of the workspace's directory and its own private ones", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([mockSegmentPrisma]);
      const segments = await getSegments("workspace-id-mock", ALL_SEGMENT_SURVEY_REFS);
      expect(segments).toEqual([mockSegment]);
      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith("workspace-id-mock");
      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: workspaceSegmentsWhere,
        select: {
          ...selectSegment,
          surveys: { ...selectSegment.surveys, where: { workspaceId: { in: ["workspace-id-mock"] } } },
        },
      });
      expect(validateInputs).toHaveBeenCalledWith(
        ["workspace-id-mock", expect.any(Object)],
        [["workspace-id-mock"], expect.any(Object)]
      );
    });

    // ENG-3282: segments reach the browser on the survey pages, so their survey references go through the
    // viewer's visibility clause in SQL.
    test("reads each segment's survey references of the workspace through the visibility clause", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);
      const visibleSurveyWhere = { OR: [{ visibility: "workspace" as const }, { ownerId: "user-1" }] };

      await getSegments("workspace-id-mock", visibleSurveyWhere);

      expect(prisma.segment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: {
            ...selectSegment,
            surveys: {
              ...selectSegment.surveys,
              where: { workspaceId: { in: ["workspace-id-mock"] }, AND: [visibleSurveyWhere] },
            },
          },
        })
      );
    });

    test("lists the surveys of the workspaces it is given, as the Segments page reads the directory", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);
      const visibleSurveyWhere = { OR: [{ visibility: "workspace" as const }, { ownerId: "user-1" }] };
      const workspaceIds = ["workspace-id-mock", "clws00000000000000000002x"];

      await getSegments("workspace-id-mock", visibleSurveyWhere, workspaceIds);

      expect(prisma.segment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            surveys: expect.objectContaining({
              where: { workspaceId: { in: workspaceIds }, AND: [visibleSurveyWhere] },
            }),
          }),
        })
      );
    });

    // ENG-7556: a private segment is its survey's targeting. Shipping one to a browser whose viewer can't see
    // that survey leaks its filters (attribute values such as emails), so the query leaves it out.
    test("leaves out the private segments of surveys hidden from the viewer", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);
      const visibleSurveyWhere = { OR: [{ visibility: "workspace" as const }, { ownerId: "user-1" }] };

      await getSegments("workspace-id-mock", visibleSurveyWhere);

      expect(prisma.segment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              workspaceSegmentsWhere,
              {
                OR: [
                  { isPrivate: false },
                  {
                    isPrivate: true,
                    AND: [{ surveys: { some: {} } }, { surveys: { every: visibleSurveyWhere } }],
                  },
                ],
              },
            ],
          },
        })
      );
    });

    test("keeps every private segment for a server-side caller that reads all survey references", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);

      await getSegments("workspace-id-mock", ALL_SEGMENT_SURVEY_REFS);

      expect(prisma.segment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: workspaceSegmentsWhere })
      );
    });

    test("should return an empty array if no segments found", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);
      const segments = await getSegments("workspace-id-mock", ALL_SEGMENT_SURVEY_REFS);
      expect(segments).toEqual([]);
    });

    test("should list no segments for a workspace with no contact directory", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce(null);

      await expect(getSegments("workspace-id-mock", ALL_SEGMENT_SURVEY_REFS)).resolves.toEqual([]);
      expect(prisma.segment.findMany).not.toHaveBeenCalled();
    });

    test("should list a shared segment whose origin workspace was deleted", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([{ ...mockSegmentPrisma, workspaceId: null }]);

      const segments = await getSegments("workspace-id-mock", ALL_SEGMENT_SURVEY_REFS);

      expect(segments).toEqual([{ ...mockSegment, workspaceId: null }]);
    });

    test("should throw DatabaseError on Prisma error", async () => {
      vi.mocked(prisma.segment.findMany).mockRejectedValue(new Error("DB error"));
      await expect(getSegments("workspace-id-mock", ALL_SEGMENT_SURVEY_REFS)).rejects.toThrow(Error);
    });
  });

  describe("getSegmentsByIds", () => {
    const workspaceId = "workspace-1";

    test("reads only the filters of the given ids the workspace reaches, in one query", async () => {
      const filters = [{ id: "filter-1" }] as unknown as TBaseFilters;
      vi.mocked(prisma.segment.findMany).mockResolvedValue([
        { id: "segment-1", filters: [] },
        { id: "segment-2", filters },
      ] as unknown as Awaited<ReturnType<typeof prisma.segment.findMany>>);

      await expect(getSegmentsByIds(["segment-1", "segment-2"], workspaceId)).resolves.toEqual([
        { id: "segment-1", filters: [] },
        { id: "segment-2", filters },
      ]);
      expect(prisma.segment.findMany).toHaveBeenCalledTimes(1);
      // Decision 24: its directory's shared segments, whichever workspace made them, and its own private ones.
      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["segment-1", "segment-2"] },
          directoryId: "directory-id-mock",
          OR: [{ isPrivate: false }, { workspaceId }],
        },
        select: { id: true, filters: true },
      });
    });

    test("reads a workspace's own segments while it has no directory", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce(null);
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);

      await getSegmentsByIds(["segment-1"], workspaceId);

      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["segment-1"] }, workspaceId, directoryId: null },
        select: { id: true, filters: true },
      });
    });

    test("maps a Prisma failure to DatabaseError", async () => {
      vi.mocked(prisma.segment.findMany).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("boom", { code: "P1", clientVersion: "5" })
      );

      await expect(getSegmentsByIds(["segment-1"], workspaceId)).rejects.toThrow(DatabaseError);
    });
  });

  describe("getPrivateSegmentFilters (ENG-7756)", () => {
    test("answers the filters the survey's private segment stores, in the workspace's directory", async () => {
      const stored = [{ id: "stored", connector: null, resource: [] }];
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValue({ filters: stored });

      await expect(getPrivateSegmentFilters(workspaceId, directoryId, surveyId)).resolves.toEqual(stored);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: {
          directoryId_title: { directoryId, title: surveyId },
          isPrivate: true,
          surveys: { every: { id: surveyId } },
        },
        select: { filters: true },
      });
    });

    test("answers none when there is no row this survey may rewrite", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(null);

      await expect(getPrivateSegmentFilters(workspaceId, directoryId, surveyId)).resolves.toBeUndefined();
      // The upsert's own ownership conditions: a shared segment holding the title is not this survey's.
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: {
          directoryId_title: { directoryId, title: surveyId },
          isPrivate: true,
          surveys: { every: { id: surveyId } },
        },
        select: { filters: true },
      });
    });
  });

  describe("hasReachablePrivateSegment (ENG-7756)", () => {
    const workspaceId = "workspace-1";
    const targetDirectoryId = "directory-1";
    // The write's own directory; and the organization's directoryless private segments, which join it with
    // their ids when their workspace does. A write into a workspace with no directory counts every
    // directory of the organization instead, since the workspace may join one, bringing the nesting segment.
    const expectedQuery = (segmentIds: string[], directoryId: string | null) => ({
      where: {
        id: { in: segmentIds },
        isPrivate: true,
        OR: [
          directoryId
            ? { directoryId }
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
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockImplementation(async (args) =>
        idsIn(args).map((id: string) => ({ id, workspaceId: "ws-a" }))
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
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockImplementation(async (args) =>
        idsIn(args)
          .filter((id: string) => id !== "survey_449")
          .map((id: string) => ({ id }))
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

  describe("createSegment", () => {
    test("should create a segment without surveyId", async () => {
      vi.mocked(prisma.segment.create).mockResolvedValue(mockSegmentPrisma);
      const segment = await createSegment(mockSegmentCreateInput, { expectedDirectoryId: directoryId });
      expect(segment).toEqual(mockSegment);
      expect(prisma.segment.create).toHaveBeenCalledWith({
        data: {
          workspaceId,
          directoryId,
          title: mockSegmentCreateInput.title,
          description: undefined,
          isPrivate: false,
          filters: [],
        },
        select: selectSegment,
      });
      expect(validateInputs).toHaveBeenCalledWith([mockSegmentCreateInput, expect.any(Object)]);
    });

    test("should create a segment with surveyId", async () => {
      const inputWithSurvey: TSegmentCreateInput = { ...mockSegmentCreateInput, surveyId };
      vi.mocked(prisma.segment.create).mockResolvedValue(mockSegmentPrisma);
      const segment = await createSegment(inputWithSurvey, { expectedDirectoryId: directoryId });
      expect(segment).toEqual(mockSegment);
      expect(prisma.segment.create).toHaveBeenCalledWith({
        data: {
          workspaceId,
          directoryId,
          title: inputWithSurvey.title,
          description: undefined,
          isPrivate: false,
          filters: [],
          surveys: { connect: { id: surveyId } },
        },
        select: selectSegment,
      });
    });

    test("should throw DatabaseError on Prisma error", async () => {
      vi.mocked(prisma.segment.create).mockRejectedValue(new Error("DB error"));
      await expect(
        createSegment(mockSegmentCreateInput, { expectedDirectoryId: directoryId })
      ).rejects.toThrow(Error);
    });

    test("should refuse a shared segment for a workspace with no contact directory", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce(null);

      await expect(
        createSegment(mockSegmentCreateInput, { expectedDirectoryId: null })
      ).rejects.toBeInstanceOf(ContactDirectoryMissingError);
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    // ENG-7756: the guard checked the filters against the directory the workspace was on. A workspace that
    // joined another one since would be written into a directory no guard counted, so the write is refused.
    test("refuses a shared segment handed a directory the workspace is not on", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce({
        id: "another-directory-id",
        matchingKey: "email",
      });

      await expect(
        createSegment(mockSegmentCreateInput, { expectedDirectoryId: directoryId })
      ).rejects.toBeInstanceOf(ContactDirectoryMissingError);
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("refuses a private segment handed a directory the workspace is not on", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce({
        id: "another-directory-id",
        matchingKey: "email",
      });

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toBeInstanceOf(ContactDirectoryMissingError);
      expect(prisma.segment.upsert).not.toHaveBeenCalled();
    });

    test("should upsert a private segment with surveyId", async () => {
      // A private segment is titled with the id of its survey (ZSegmentCreateInput).
      const privateInputWithSurvey: TSegmentCreateInput = {
        ...mockSegmentCreateInput,
        title: surveyId,
        isPrivate: true,
        surveyId,
      };
      const privateSegmentPrisma = { ...mockSegmentPrisma, isPrivate: true };
      vi.mocked(prisma.segment.upsert).mockResolvedValue(privateSegmentPrisma);
      const segment = await createSegment(privateInputWithSurvey, { expectedDirectoryId: directoryId });
      expect(segment).toEqual({ ...mockSegment, isPrivate: true });
      expect(prisma.segment.upsert).toHaveBeenCalledWith({
        where: {
          directoryId_title: {
            directoryId,
            title: privateInputWithSurvey.title,
          },
          isPrivate: true,
          surveys: { every: { id: surveyId } },
        },
        create: {
          workspaceId,
          directoryId,
          title: privateInputWithSurvey.title,
          description: undefined,
          isPrivate: true,
          filters: [],
          surveys: { connect: { id: surveyId } },
        },
        update: {
          description: undefined,
          filters: [],
          surveys: { connect: { id: surveyId } },
        },
        select: selectSegment,
      });
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    // ENG-6956: the private key is chosen on the server, so even an input that slipped past the schema
    // (validateInputs is mocked here) cannot point the upsert at another survey's segment.
    test("should key a private segment by its survey id, not by the client's title", async () => {
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });

      await createSegment(
        { ...mockSegmentCreateInput, title: "other-survey-id", isPrivate: true, surveyId },
        { expectedDirectoryId: directoryId }
      );

      expect(prisma.segment.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            directoryId_title: { directoryId, title: surveyId },
            isPrivate: true,
            surveys: { every: { id: surveyId } },
          },
          create: expect.objectContaining({ title: surveyId }),
        })
      );
    });

    // Decision 3: a workspace with no directory still gives its app surveys a private segment.
    test("should key a private segment by its workspace while the workspace has no directory", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce(null);
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });

      await createSegment(
        { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
        { expectedDirectoryId: null }
      );

      expect(prisma.segment.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            workspaceId_title: { workspaceId, title: surveyId },
            isPrivate: true,
            surveys: { every: { id: surveyId } },
          },
          create: expect.objectContaining({ workspaceId, directoryId: null }),
        })
      );
    });

    test("should retry a private upsert once, in a fresh transaction, when a concurrent first save created the segment", async () => {
      const clash = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      });
      vi.mocked(prisma.segment.upsert)
        .mockRejectedValueOnce(clash)
        .mockResolvedValueOnce({ ...mockSegmentPrisma, isPrivate: true });

      const segment = await createSegment(
        { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
        { expectedDirectoryId: directoryId }
      );

      expect(segment.id).toBe(segmentId);
      expect(prisma.segment.upsert).toHaveBeenCalledTimes(2);
      // A clash aborts the transaction it happened in, so the retry runs in a new one: a retry inside the
      // same transaction would leave the second statement to fail on a real database.
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    // ENG-7756: the guard checked the new tree against the stored one, so the write lands only while that
    // tree is still stored. A concurrent write that removed a reference is a conflict, not an overwrite.
    test("lands a checked private upsert only while the tree it was checked against is stored", async () => {
      const stored = [{ id: "stored", connector: null, resource: [] }];
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValue({
        id: segmentId,
        isPrivate: true,
        filters: stored,
      });
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });
      // The row the keys are held for, locked inside the write.
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ filters: stored }] as never);

      await createSegment(
        { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId, filters: stored },
        { expectedDirectoryId: directoryId, expectedFilters: stored }
      );

      expect(prisma.segment.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ filters: { equals: stored } }),
        })
      );
    });

    test("conditions the write on an existing row's empty tree", async () => {
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValue({
        id: segmentId,
        isPrivate: true,
        filters: [],
      });
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ filters: [] }] as never);

      await createSegment(
        { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
        { expectedDirectoryId: directoryId, expectedFilters: [] }
      );

      expect(prisma.segment.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ filters: { equals: [] } }) })
      );
    });

    test("answers a conflict when the row it was checked against was deleted meanwhile", async () => {
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValue({
        id: "deleted-row",
        isPrivate: true,
        filters: [{ id: "checked", connector: null, resource: [] }],
      });
      // The row is gone by the write, so the upsert takes its create branch: a new id.
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ nested: false }]);
      // Gone by the time the write locks it.
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([] as never);

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
          {
            expectedDirectoryId: directoryId,
            expectedFilters: [{ id: "checked", connector: null, resource: [] }],
          }
        )
      ).rejects.toBeInstanceOf(SegmentSurveysChangedError);
    });

    test("refuses a baseline without the directory it was read from", async () => {
      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
          { expectedDirectoryId: null, expectedFilters: [] }
        )
      ).rejects.toThrow("expectedFilters needs the directory the stored tree was read from");
      expect(prisma.segment.upsert).not.toHaveBeenCalled();
    });

    test("answers a conflict, without retrying, when that tree changed meanwhile", async () => {
      const clash = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      });
      // The update branch missed (the stored tree changed), so the create clashed on the title.
      vi.mocked(prisma.segment.upsert).mockRejectedValueOnce(clash).mockRejectedValueOnce(clash);

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
          {
            expectedDirectoryId: directoryId,
            expectedFilters: [{ id: "checked", connector: null, resource: [] }],
          }
        )
      ).rejects.toBeInstanceOf(SegmentSurveysChangedError);

      // One attempt: a retry would meet the same tree.
      expect(prisma.segment.upsert).toHaveBeenCalledTimes(1);
    });

    test("should refuse a private upsert whose title a shared segment holds (the clash persists)", async () => {
      const clash = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      });
      vi.mocked(prisma.segment.upsert).mockRejectedValueOnce(clash).mockRejectedValueOnce(clash);

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toBeInstanceOf(InvalidInputError);
      expect(prisma.segment.upsert).toHaveBeenCalledTimes(2);
    });

    test("should not retry a private upsert on any other Prisma error", async () => {
      vi.mocked(prisma.segment.upsert).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Foreign key constraint failed", {
          code: "P2003",
          clientVersion: "test",
        })
      );

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: surveyId, isPrivate: true, surveyId },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toBeInstanceOf(DatabaseError);
      expect(prisma.segment.upsert).toHaveBeenCalledTimes(1);
    });

    test("should keep any other Prisma error a DatabaseError", async () => {
      vi.mocked(prisma.segment.create).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Foreign key constraint failed", {
          code: "P2003",
          clientVersion: "test",
        })
      );

      await expect(
        createSegment({ ...mockSegmentCreateInput, surveyId }, { expectedDirectoryId: directoryId })
      ).rejects.toBeInstanceOf(DatabaseError);
    });

    // ENG-6956: the ticket's overwrite needs a shared segment (or any title a caller picks) that is
    // really a survey's id. The private upsert is covered against real Postgres in
    // integration/segment-private-title.integration.test.ts.
    // Titles are unique per directory, so the id of a survey in any workspace of it is refused.
    test("should refuse a shared segment titled with the id of a survey in the directory", async () => {
      vi.mocked(prisma.survey.findFirst, { partial: true, deep: true }).mockResolvedValueOnce({
        id: "other-survey-id",
      });

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, title: "other-survey-id", surveyId },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findFirst).toHaveBeenCalledWith({
        where: {
          id: "other-survey-id",
          workspace: { organization: { contactDirectories: { some: { id: directoryId } } } },
        },
        select: { id: true },
      });
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });
  });

  describe("cloneSegment", () => {
    const clonedSegmentId = "cloned-segment-id";
    const clonedSegmentPrisma = {
      ...mockSegmentPrisma,
      id: clonedSegmentId,
      title: "Copy of Test Segment (1)",
    };
    const clonedSegment = {
      ...mockSegment,
      id: clonedSegmentId,
      title: "Copy of Test Segment (1)",
      activeSurveys: [{ id: surveyId, name: "Test Survey" }],
      inactiveSurveys: [],
    };

    // The survey's workspace, another one on the segment's directory: it is the copy's origin.
    const surveyWorkspaceId = "survey-workspace-id";

    beforeEach(() => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.segment.findMany).mockResolvedValue([mockSegmentPrisma]);
      vi.mocked(prisma.segment.create).mockResolvedValue(clonedSegmentPrisma);
    });

    test("should clone a segment successfully with suffix (1)", async () => {
      const result = await cloneSegment(segmentId, surveyId, surveyWorkspaceId);
      expect(result).toEqual(clonedSegment);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
      // Only the directory's copies of this segment are read, not every title of the directory.
      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: { directoryId, title: { startsWith: "Copy of Test Segment" } },
        select: { title: true },
      });
      expect(prisma.segment.create).toHaveBeenCalledWith({
        data: {
          title: "Copy of Test Segment (1)",
          description: mockSegment.description,
          isPrivate: mockSegment.isPrivate,
          workspaceId: surveyWorkspaceId,
          directoryId,
          filters: mockSegment.filters,
          surveys: { connect: { id: surveyId } },
        },
        select: selectSegment,
      });
    });

    test("should clone a segment successfully with incremented suffix", async () => {
      const existingCopyPrisma = { ...mockSegmentPrisma, id: "copy-1", title: "Copy of Test Segment (1)" };
      const clonedSegmentPrisma2 = { ...clonedSegmentPrisma, title: "Copy of Test Segment (2)" };
      const clonedSegment2 = {
        ...clonedSegment,
        title: "Copy of Test Segment (2)",
        activeSurveys: [{ id: surveyId, name: "Test Survey" }],
        inactiveSurveys: [],
      };

      vi.mocked(prisma.segment.findMany).mockResolvedValue([mockSegmentPrisma, existingCopyPrisma]);
      vi.mocked(prisma.segment.create).mockResolvedValue(clonedSegmentPrisma2);

      const result = await cloneSegment(segmentId, surveyId, surveyWorkspaceId);
      expect(result).toEqual(clonedSegment2);
      expect(prisma.segment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ title: "Copy of Test Segment (2)" }),
        })
      );
    });

    test("creates no copy once the survey's workspace has left the segment's directory", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([mockSegmentPrisma]);
      // The copy route checked the workspace's directory; a removal committed before the insert.
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({
        id: "other-directory",
        matchingKey: "email",
      });

      await expect(cloneSegment(segmentId, surveyId, surveyWorkspaceId)).rejects.toThrow(
        ResourceNotFoundError
      );
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("numbers the copy after the highest exact copy, whatever order the titles come in", async () => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([
        { ...mockSegmentPrisma, id: "copy-3", title: "Copy of Test Segment (3)" },
        { ...mockSegmentPrisma, id: "copy-1", title: "Copy of Test Segment (1)" },
        { ...mockSegmentPrisma, id: "plus", title: "Copy of Test Segment Plus" },
      ]);
      vi.mocked(prisma.segment.create).mockResolvedValue(clonedSegmentPrisma);

      await cloneSegment(segmentId, surveyId, surveyWorkspaceId);

      expect(prisma.segment.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ title: "Copy of Test Segment (4)" }) })
      );
    });

    test("escapes LIKE wildcards in the title it searches copies by", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, title: "50%_off" });

      await cloneSegment(segmentId, surveyId, surveyWorkspaceId);

      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: { directoryId, title: { startsWith: String.raw`Copy of 50\%\_off` } },
        select: { title: true },
      });
    });

    test("should throw ResourceNotFoundError if original segment not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(null);
      await expect(cloneSegment(segmentId, surveyId, surveyWorkspaceId)).rejects.toThrow(
        ResourceNotFoundError
      );
    });

    test("should throw ValidationError if filters are invalid", async () => {
      // Typed as a filter, but its id is no cuid2, so the stored filters fail to parse.
      const invalidFilterSegment = { ...mockSegmentPrisma, filters: [planFilter("not a filter id")] };
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(invalidFilterSegment);
      await expect(cloneSegment(segmentId, surveyId, surveyWorkspaceId)).rejects.toThrow(ValidationError);
    });

    test("should throw DatabaseError on Prisma create error", async () => {
      vi.mocked(prisma.segment.create).mockRejectedValue(new Error("DB create error"));
      await expect(cloneSegment(segmentId, surveyId, surveyWorkspaceId)).rejects.toThrow(Error);
    });
  });

  describe("deleteSegment", () => {
    const segmentToDeletePrisma = { ...mockSegmentPrisma, surveys: [] };
    const segmentToDelete = { ...mockSegment, surveys: [], activeSurveys: [], inactiveSurveys: [] };

    beforeEach(() => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(segmentToDeletePrisma);
      vi.mocked(prisma.$executeRaw).mockResolvedValue(1);
    });

    test("deletes an unused segment in one guarded statement, scoped to its workspace", async () => {
      await expect(deleteSegment(segmentId)).resolves.toEqual(segmentToDelete);

      expect(prisma.$executeRaw).toHaveBeenCalledOnce();
      expect(vi.mocked(prisma.$executeRaw).mock.calls[0].slice(1)).toEqual(
        expect.arrayContaining([segmentId, workspaceId])
      );
      expect(prisma.segment.delete).not.toHaveBeenCalled();
    });

    test("should throw ResourceNotFoundError if segment not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(null);
      await expect(deleteSegment(segmentId)).rejects.toThrow(ResourceNotFoundError);
    });

    test("refuses a segment linked to surveys without trying the delete", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      await expect(deleteSegment(segmentId)).rejects.toThrow(
        new OperationNotAllowedError("Cannot delete a segment that is associated with a survey")
      );
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });

    test("names nesting when the guarded delete matched nothing and no survey links it (ENG-7269)", async () => {
      vi.mocked(prisma.$executeRaw).mockResolvedValue(0);
      vi.mocked(prisma.segment.findUnique)
        .mockResolvedValueOnce(segmentToDeletePrisma)
        .mockResolvedValueOnce({ _count: { surveys: 0 } } as never);

      await expect(deleteSegment(segmentId)).rejects.toThrow(
        new OperationNotAllowedError("Cannot delete a segment that another segment's filters use")
      );
    });

    test("names a survey connected since the read (ENG-7269)", async () => {
      vi.mocked(prisma.$executeRaw).mockResolvedValue(0);
      vi.mocked(prisma.segment.findUnique)
        .mockResolvedValueOnce(segmentToDeletePrisma)
        .mockResolvedValueOnce({ _count: { surveys: 1 } } as never);

      await expect(deleteSegment(segmentId)).rejects.toThrow(
        new OperationNotAllowedError("Cannot delete a segment that is associated with a survey")
      );
    });

    test("answers a segment deleted meanwhile with ResourceNotFoundError (ENG-7269)", async () => {
      vi.mocked(prisma.$executeRaw).mockResolvedValue(0);
      vi.mocked(prisma.segment.findUnique)
        .mockResolvedValueOnce(segmentToDeletePrisma)
        .mockResolvedValueOnce(null);

      await expect(deleteSegment(segmentId)).rejects.toThrow(ResourceNotFoundError);
    });

    test("maps a Prisma error to DatabaseError", async () => {
      vi.mocked(prisma.$executeRaw).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("boom", { code: "P2010", clientVersion: "test" })
      );
      await expect(deleteSegment(segmentId)).rejects.toThrow(DatabaseError);
    });
  });

  describe("getSurveyIdsTargetedThroughNesting", () => {
    test("returns the surveys the nesting query finds, scoped by the segment's own directory (ENG-7269)", async () => {
      vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "survey-a" }, { id: "survey-b" }]);

      await expect(getSurveyIdsTargetedThroughNesting(segmentId)).resolves.toEqual(["survey-a", "survey-b"]);
      const [, ...params] = vi.mocked(prisma.$queryRaw).mock.calls[0];
      expect(params).toEqual(expect.arrayContaining([segmentId]));
      expect(params).not.toContain(workspaceId);
    });

    test("wraps a Prisma error in a DatabaseError", async () => {
      vi.mocked(prisma.$queryRaw).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("boom", { code: "P2010", clientVersion: "test" })
      );

      await expect(getSurveyIdsTargetedThroughNesting(segmentId)).rejects.toThrow(DatabaseError);
    });
  });

  describe("resetSegmentInSurvey", () => {
    const privateSegmentId = "private-segment-id";
    const privateSegmentPrisma = {
      ...mockSegmentPrisma,
      id: privateSegmentId,
      title: surveyId,
      isPrivate: true,
      filters: [], // Simplified filters to avoid type issues
      surveys: [{ id: surveyId, name: "Test Survey", status: "inProgress" }],
    };
    const resetPrivateSegmentPrisma = { ...privateSegmentPrisma, filters: [] };
    const resetPrivateSegment = {
      ...mockSegment,
      id: privateSegmentId,
      title: surveyId,
      isPrivate: true,
      filters: [],
      activeSurveys: [{ id: surveyId, name: "Test Survey" }],
      inactiveSurveys: [],
    };

    beforeEach(() => {
      vi.mocked(getSurvey).mockResolvedValue(mockSurvey as Awaited<ReturnType<typeof getSurvey>>);
      vi.mocked(prisma.segment.findFirst).mockResolvedValue(privateSegmentPrisma);
      vi.mocked(prisma.survey.update, { partial: true, deep: true }).mockResolvedValue({});
      vi.mocked(prisma.segment.update, { partial: true, deep: true }).mockResolvedValue(
        resetPrivateSegmentPrisma
      );
      vi.mocked(prisma.segment.create, { partial: true, deep: true }).mockResolvedValue(
        resetPrivateSegmentPrisma
      );
    });

    test("refuses resetting a private segment other surveys also use, without writing (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue({
        ...privateSegmentPrisma,
        surveys: [
          ...privateSegmentPrisma.surveys,
          { id: "other-survey", name: "Other", status: "inProgress" },
        ],
      } as never);

      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(
        "This survey's targeting segment is also used by other surveys, so it can't be reset here."
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("answers a survey linked to the segment since the read with the same refusal, not a 500 (ENG-7269)", async () => {
      vi.mocked(prisma.segment.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("No record found", { code: "P2025", clientVersion: "test" })
      );

      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(
        new InvalidInputError(
          "This survey's targeting segment is also used by other surveys, so it can't be reset here."
        )
      );
    });

    // ENG-7561: a segment that is not the survey's own holds its id as title, so the create clashes on it.
    test("refuses, as input, when another segment holds the survey's id as title and the create clashes", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.segment.create).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        })
      );

      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(
        new InvalidInputError(SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE)
      );
    });

    test("keeps any other failure of that create a database error", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.segment.create).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Timed out", { code: "P2024", clientVersion: "test" })
      );

      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(DatabaseError);
    });

    test("keeps a miss elsewhere in the reset a database error, not the shared-segment refusal", async () => {
      vi.mocked(prisma.survey.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("No record found", { code: "P2025", clientVersion: "test" })
      );

      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(DatabaseError);
    });

    test("refuses emptying a private segment another segment nests (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue({
        ...privateSegmentPrisma,
        filters: [planFilter("f1")],
      });
      vi.mocked(prisma.$queryRaw).mockResolvedValue([{ nested: true }]);

      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(InvalidInputError);
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("resets a nested private segment that is already empty without the nesting lookup", async () => {
      await resetSegmentInSurvey(surveyId);

      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    test("should reset filters of existing private segment", async () => {
      const result = await resetSegmentInSurvey(surveyId);

      expect(result).toEqual(resetPrivateSegment);
      expect(getSurvey).toHaveBeenCalledWith(surveyId);
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.segment.findFirst).toHaveBeenCalledWith({
        where: { directoryId, title: surveyId, isPrivate: true },
        select: selectSegment,
      });
      expect(prisma.survey.update).toHaveBeenCalledWith({
        where: { id: surveyId },
        data: { segment: { connect: { id: privateSegmentId } } },
      });
      expect(prisma.segment.update).toHaveBeenCalledWith({
        where: { id: privateSegmentId, surveys: { every: { id: surveyId } } },
        data: { filters: [] },
        select: selectSegment,
      });
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("should create a new private segment if none exists", async () => {
      vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
      const result = await resetSegmentInSurvey(surveyId);

      expect(result).toEqual(resetPrivateSegment);
      expect(getSurvey).toHaveBeenCalledWith(surveyId);
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.segment.findFirst).toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.segment.update).not.toHaveBeenCalled();
      expect(prisma.segment.create).toHaveBeenCalledWith({
        data: {
          title: surveyId,
          isPrivate: true,
          filters: [],
          surveys: { connect: { id: surveyId } },
          workspaceId,
          directoryId,
        },
        select: selectSegment,
      });
    });

    test("should find the private segment in the workspace while the workspace has no directory", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce(null);

      await resetSegmentInSurvey(surveyId);

      expect(prisma.segment.findFirst).toHaveBeenCalledWith({
        where: { workspaceId, title: surveyId, isPrivate: true },
        select: selectSegment,
      });
    });

    test("should throw ResourceNotFoundError if survey not found", async () => {
      vi.mocked(getSurvey).mockResolvedValue(null);
      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(ResourceNotFoundError);
    });

    test("should throw DatabaseError on transaction error", async () => {
      // Once: `vi.clearAllMocks` keeps implementations, and the passthrough must survive for later tests.
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(new Error("DB transaction error"));
      await expect(resetSegmentInSurvey(surveyId)).rejects.toThrow(Error);
    });
  });

  describe("updateSegment", () => {
    const updatedSegmentPrisma = { ...mockSegmentPrisma, title: "Updated Segment" };
    const updatedSegment = {
      ...mockSegment,
      title: "Updated Segment",
      activeSurveys: [{ id: surveyId, name: "Test Survey" }],
      inactiveSurveys: [],
    };
    const updateData: TSegmentUpdateInput = { title: "Updated Segment" };

    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(prisma.segment.update).mockResolvedValue(updatedSegmentPrisma);
    });

    test("should update a segment successfully", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      const result = await updateSegment(segmentId, updateData);

      expect(result).toEqual(updatedSegment);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
      expect(prisma.segment.update).toHaveBeenCalledWith({
        where: { id: segmentId },
        data: { ...updateData, surveys: undefined },
        select: selectSegment,
      });
      expect(validateInputs).toHaveBeenCalledWith(
        [segmentId, expect.any(Object)],
        [updateData, expect.any(Object)]
      );
    });

    test("guards the write on the surveys the caller was authorized to target (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      await updateSegment(segmentId, updateData, { connectedSurveyIds: [surveyId, surveyId] });

      expect(prisma.segment.update).toHaveBeenCalledWith({
        where: { id: segmentId, surveys: { every: { id: { in: [surveyId] } } } },
        data: { ...updateData, surveys: undefined },
        select: selectSegment,
      });
    });

    test("guards a filter change on the filters it was checked against (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      const expectedFilters = [{ id: "stored" }] as unknown as TBaseFilters;

      await updateSegment(segmentId, updateData, { connectedSurveyIds: [surveyId], expectedFilters });

      expect(prisma.segment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: segmentId,
            filters: { equals: expectedFilters },
            surveys: { every: { id: { in: [surveyId] } } },
          },
        })
      );
    });

    test("guards a write on the privacy its Restricted check was judged by (ENG-7539)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      await updateSegment(segmentId, updateData, { expectedIsPrivate: true });

      expect(prisma.segment.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: segmentId, isPrivate: true } })
      );
    });

    test("guards a write on a shared segment staying shared (ENG-7539)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      await updateSegment(segmentId, updateData, { expectedIsPrivate: false });

      expect(prisma.segment.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: segmentId, isPrivate: false } })
      );
    });

    test("answers a changed connected set with SegmentSurveysChangedError (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.segment.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("No record found", {
          code: "P2025",
          clientVersion: "test",
        })
      );

      await expect(
        updateSegment(segmentId, updateData, { connectedSurveyIds: [surveyId] })
      ).rejects.toBeInstanceOf(SegmentSurveysChangedError);

      expect(prisma.segment.findUnique).toHaveBeenLastCalledWith({
        where: { id: segmentId },
        select: { id: true },
      });
    });

    test("answers a segment deleted under a guarded write with ResourceNotFoundError (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique)
        .mockResolvedValueOnce(mockSegmentPrisma)
        .mockResolvedValueOnce(null);
      vi.mocked(prisma.segment.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("No record found", {
          code: "P2025",
          clientVersion: "test",
        })
      );

      await expect(updateSegment(segmentId, updateData, { connectedSurveyIds: [surveyId] })).rejects.toThrow(
        ResourceNotFoundError
      );
    });

    test("refuses making a shared segment private (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      await expect(updateSegment(segmentId, { isPrivate: true })).rejects.toThrow(
        new InvalidInputError("A shared segment can't be made private")
      );
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("refuses connecting another survey to a private segment (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        title: surveyId,
        isPrivate: true,
      });

      await expect(updateSegment(segmentId, { surveys: [surveyId, "other-survey-id"] })).rejects.toThrow(
        new InvalidInputError("A private segment targets only its own survey")
      );
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("lets a private segment connect surveys as it becomes shared (ENG-7269)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        title: surveyId,
        isPrivate: true,
      });
      vi.mocked(prisma.survey.findFirst).mockResolvedValue(null);

      await updateSegment(segmentId, {
        title: "Shared",
        isPrivate: false,
        surveys: [surveyId, "other-survey-id"],
      });

      expect(prisma.segment.update).toHaveBeenCalledOnce();
    });

    test("should refuse renaming a segment to the id of a survey in its directory (ENG-6956)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.survey.findFirst, { partial: true, deep: true }).mockResolvedValueOnce({
        id: "other-survey-id",
      });

      await expect(updateSegment(segmentId, { title: "other-survey-id" })).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findFirst).toHaveBeenCalledWith({
        where: {
          id: "other-survey-id",
          workspace: { organization: { contactDirectories: { some: { id: directoryId } } } },
        },
        select: { id: true },
      });
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("should not look up a survey when a shared segment keeps its title", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      const result = await updateSegment(segmentId, { title: mockSegmentPrisma.title });

      expect(result).toEqual(updatedSegment);
      expect(prisma.survey.findFirst).not.toHaveBeenCalled();
      expect(prisma.segment.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ title: mockSegmentPrisma.title }) })
      );
    });

    test("should check the kept title when a private segment turns shared (ENG-6956)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        title: surveyId,
        isPrivate: true,
      });
      vi.mocked(prisma.survey.findFirst, { partial: true, deep: true }).mockResolvedValueOnce({
        id: surveyId,
      });

      await expect(updateSegment(segmentId, { isPrivate: false })).rejects.toBeInstanceOf(InvalidInputError);

      expect(prisma.survey.findFirst).toHaveBeenCalledWith({
        where: {
          id: surveyId,
          workspace: { organization: { contactDirectories: { some: { id: directoryId } } } },
        },
        select: { id: true },
      });
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("should check a segment with no directory against its organization's surveys (ENG-6956, ENG-7561)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, directoryId: null });
      vi.mocked(prisma.survey.findFirst, { partial: true, deep: true }).mockResolvedValueOnce({
        id: "other-survey-id",
      });

      await expect(updateSegment(segmentId, { title: "other-survey-id" })).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.findFirst).toHaveBeenCalledWith({
        where: {
          id: "other-survey-id",
          workspace: { organization: { workspaces: { some: { id: workspaceId } } } },
        },
        select: { id: true },
      });
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("should refuse renaming a segment that stays private (ENG-6956)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        title: surveyId,
        isPrivate: true,
      });

      await expect(updateSegment(segmentId, { title: "Renamed" })).rejects.toThrow(
        new InvalidInputError("A private segment keeps the id of its survey as title")
      );
      await expect(updateSegment(segmentId, { title: "Renamed", isPrivate: true })).rejects.toThrow(
        new InvalidInputError("A private segment keeps the id of its survey as title")
      );

      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    // A guard test: that the conversion is saved is shown against real Postgres in
    // integration/segment-private-title.integration.test.ts.
    test("should not refuse a rename when a private segment turns shared (ENG-6956)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        title: surveyId,
        isPrivate: true,
      });
      vi.mocked(prisma.survey.findFirst).mockResolvedValueOnce(null);

      await expect(
        updateSegment(segmentId, { title: "Loyal users", isPrivate: false })
      ).resolves.toBeDefined();
    });

    test("should update segment with survey connections", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);

      const newSurveyId = "new-survey-id";
      const updateDataWithSurveys: TSegmentUpdateInput = { ...updateData, surveys: [newSurveyId] };
      const updatedSegmentPrismaWithSurvey = {
        ...updatedSegmentPrisma,
        surveys: [{ id: newSurveyId, name: "New Survey", status: "draft" }],
      };
      const updatedSegmentWithSurvey = {
        ...updatedSegment,
        surveys: [newSurveyId],
        activeSurveys: [],
        inactiveSurveys: [{ id: newSurveyId, name: "New Survey" }],
      };

      vi.mocked(prisma.segment.update).mockResolvedValue(updatedSegmentPrismaWithSurvey);

      const result = await updateSegment(segmentId, updateDataWithSurveys);

      expect(result).toEqual(updatedSegmentWithSurvey);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
      expect(prisma.segment.update).toHaveBeenCalledWith({
        where: { id: segmentId },
        data: {
          ...updateData,
          surveys: { connect: [{ id: newSurveyId }] },
        },
        select: selectSegment,
      });
    });

    test("should throw ResourceNotFoundError if segment not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(null);

      await expect(updateSegment(segmentId, updateData)).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("should throw DatabaseError on Prisma update error", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.segment.update).mockRejectedValue(new Error("DB update error"));

      await expect(updateSegment(segmentId, updateData)).rejects.toThrow(Error);

      expect(prisma.segment.findUnique).toHaveBeenCalledWith({
        where: { id: segmentId },
        select: selectSegment,
      });
      expect(prisma.segment.update).toHaveBeenCalled();
    });

    test("should refuse renaming onto a title another segment holds (ENG-6956)", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.segment.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        })
      );

      const update = updateSegment(segmentId, updateData);
      await expect(update).rejects.toBeInstanceOf(InvalidInputError);
      await expect(update).rejects.toThrow("A segment with this title already exists");
    });
  });

  describe("getSegmentsByAttributeKey", () => {
    const segmentWithAttrPrisma = {
      ...mockSegmentPrisma,
      id: "seg-attr-1",
      filters: [
        {
          connector: null,
          resource: {
            root: { type: "attribute", contactAttributeKey: attributeKey },
            qualifier: { operator: "equals" },
            value: "test@test.com",
          },
        },
      ],
    } as unknown as PrismaSegment & { directoryId: string | null };
    const segmentWithoutAttrPrisma = { ...mockSegmentPrisma, id: "seg-attr-2", filters: [] };

    beforeEach(() => {
      vi.mocked(prisma.segment.findMany).mockResolvedValue([segmentWithAttrPrisma, segmentWithoutAttrPrisma]);
    });

    test("should return segments containing the attribute key", async () => {
      const result = await getSegmentsByAttributeKey("workspace-id-mock", attributeKey);
      expect(result).toEqual([segmentWithAttrPrisma]);
      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: { directoryId, OR: [{ isPrivate: false }, { workspaceId: "workspace-id-mock" }] },
        select: selectSegment,
      });
      expect(validateInputs).toHaveBeenCalledWith(
        ["workspace-id-mock", expect.any(Object)],
        [attributeKey, expect.any(Object)]
      );
    });

    test("should return empty array if no segments match", async () => {
      const result = await getSegmentsByAttributeKey("workspace-id-mock", "nonexistentKey");
      expect(result).toEqual([]);
    });

    test("should return segments with nested attribute key", async () => {
      const nestedSegmentPrisma = {
        ...mockSegmentPrisma,
        id: "seg-attr-nested",
        filters: [
          {
            connector: null,
            resource: [
              {
                connector: null,
                resource: {
                  root: { type: "attribute", contactAttributeKey: attributeKey },
                  qualifier: { operator: "equals" },
                  value: "nested@test.com",
                },
              },
            ],
          },
        ],
      } as unknown as PrismaSegment & { directoryId: string | null };
      vi.mocked(prisma.segment.findMany).mockResolvedValue([nestedSegmentPrisma, segmentWithoutAttrPrisma]);

      const result = await getSegmentsByAttributeKey("workspace-id-mock", attributeKey);
      expect(result).toEqual([nestedSegmentPrisma]);
    });

    test("should throw DatabaseError on Prisma error", async () => {
      vi.mocked(prisma.segment.findMany).mockRejectedValue(new Error("DB error"));
      await expect(getSegmentsByAttributeKey("workspace-id-mock", attributeKey)).rejects.toThrow(Error);
    });
  });

  // Decision 24: a caller acts on a segment through the workspace they work in, and every workspace of
  // the segment's directory may use it.
  describe("getSegmentInWorkspace", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    });

    test("returns a segment another workspace of the directory made", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, workspaceId: "other" });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).resolves.toEqual({
        ...mockSegment,
        workspaceId: "other",
      });
      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
    });

    test("returns a segment whose origin workspace was deleted", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, workspaceId: null });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).resolves.toMatchObject({ id: segmentId });
    });

    test("refuses a segment of another directory as not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        directoryId: "elsewhere",
      });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
    });

    test("refuses another workspace's private segment on the same directory as not found", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({
        ...mockSegmentPrisma,
        isPrivate: true,
        workspaceId: "other",
      });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
    });

    test("returns the workspace's own private segment", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).resolves.toMatchObject({ id: segmentId });
    });

    test("refuses any segment for a workspace with no directory", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, directoryId: null });
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

      await expect(getSegmentInWorkspace(segmentId, workspaceId)).rejects.toBeInstanceOf(
        ResourceNotFoundError
      );
    });
  });

  describe("getOtherWorkspaceSurveyIds", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    });

    test("returns the ids that are surveys of another workspace on the directory", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([{ id: "s-other" }]);

      await expect(
        getOtherWorkspaceSurveyIds(workspaceId, ["s-other", "s-unknown", "s-other"])
      ).resolves.toEqual(["s-other"]);
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["s-other", "s-unknown"] },
          workspaceId: { notIn: [workspaceId] },
          workspace: { contactDirectoryId: directoryId },
        },
        select: { id: true },
      });
    });

    test("leaves out every workspace of a scope of several (a v3 write through linked workspaces)", async () => {
      vi.mocked(prisma.survey.findMany, { partial: true, deep: true }).mockResolvedValue([{ id: "s-other" }]);

      await expect(getOtherWorkspaceSurveyIds([workspaceId, "ws-two"], ["s-other"])).resolves.toEqual([
        "s-other",
      ]);
      expect(getWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
      expect(prisma.survey.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["s-other"] },
          workspaceId: { notIn: [workspaceId, "ws-two"] },
          workspace: { contactDirectoryId: directoryId },
        },
        select: { id: true },
      });
    });

    // ENG-7797: a write's re-check under its locks reads through its transaction, never the global client.
    test("reads the directory and the surveys through a transaction it is given", async () => {
      const tx = {
        workspace: { findUnique: vi.fn().mockResolvedValue({ contactDirectory: { id: directoryId } }) },
        survey: { findMany: vi.fn().mockResolvedValue([{ id: "s-other" }]) },
      };

      await expect(
        getOtherWorkspaceSurveyIds(workspaceId, ["s-other"], tx as unknown as Prisma.TransactionClient)
      ).resolves.toEqual(["s-other"]);
      expect(tx.workspace.findUnique).toHaveBeenCalledWith({
        where: { id: workspaceId },
        select: { contactDirectory: { select: { id: true } } },
      });
      expect(tx.survey.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ workspace: { contactDirectoryId: directoryId } }),
        })
      );
      expect(getWorkspaceContactDirectory).not.toHaveBeenCalled();
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });

    test("asks nothing for no ids or a workspace with no directory", async () => {
      await expect(getOtherWorkspaceSurveyIds(workspaceId, [])).resolves.toEqual([]);
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);
      await expect(getOtherWorkspaceSurveyIds(workspaceId, ["s-other"])).resolves.toEqual([]);
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });
  });

  describe("compareValues", () => {
    test.each([
      ["equals", "hello", "hello", true],
      ["equals", "hello", "world", false],
      ["notEquals", "hello", "world", true],
      ["notEquals", "hello", "hello", false],
      ["contains", "hello world", "world", true],
      ["contains", "hello world", "planet", false],
      ["doesNotContain", "hello world", "planet", true],
      ["doesNotContain", "hello world", "world", false],
      ["startsWith", "hello world", "hello", true],
      ["startsWith", "hello world", "world", false],
      ["endsWith", "hello world", "world", true],
      ["endsWith", "hello world", "hello", false],
      ["equals", 10, 10, true],
      ["equals", 10, 5, false],
      ["notEquals", 10, 5, true],
      ["notEquals", 10, 10, false],
      ["lessThan", 5, 10, true],
      ["lessThan", 10, 5, false],
      ["lessThan", 5, 5, false],
      ["lessEqual", 5, 10, true],
      ["lessEqual", 5, 5, true],
      ["lessEqual", 10, 5, false],
      ["greaterThan", 10, 5, true],
      ["greaterThan", 5, 10, false],
      ["greaterThan", 5, 5, false],
      ["greaterEqual", 10, 5, true],
      ["greaterEqual", 5, 5, true],
      ["greaterEqual", 5, 10, false],
      ["isSet", "hello", "", true],
      ["isSet", 0, "", true],
      ["isSet", undefined, "", false],
      ["isNotSet", "", "", true],
      ["isNotSet", null, "", true],
      ["isNotSet", undefined, "", true],
      ["isNotSet", "hello", "", false],
      ["isNotSet", 0, "", false],
    ])("should return %s for operator '%s' with values '%s' and '%s'", (operator, a, b, expected) => {
      //@ts-expect-error ignore
      expect(compareValues(a, b, operator)).toBe(expected);
    });

    test("should throw error for unknown operator", () => {
      //@ts-expect-error ignore
      expect(() => compareValues("a", "b", "unknownOperator")).toThrow(
        "Unexpected operator: unknownOperator"
      );
    });
  });

  describe("evaluateSegment", () => {
    const userId = "user-123";
    const userData = {
      userId,
      attributes: { email: "test@example.com", plan: "premium", age: 30 },
      deviceType: "desktop" as const,
    } as unknown as TEvaluateSegmentUserData;

    beforeEach(() => {
      vi.clearAllMocks();
    });

    test("should return true for empty filters", async () => {
      const result = await evaluateSegment(userData, []);
      expect(result).toBe(true);
    });

    test("should evaluate attribute 'equals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
      ] as TBaseFilters; // Cast needed for evaluateSegment input type
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate attribute 'equals' correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate attribute 'isNotSet' correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "isNotSet" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate attribute 'isSet' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "isSet" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate attribute 'greaterThan' (number) correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "age" },
            qualifier: { operator: "greaterThan" },
            value: 25,
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate person 'userId' 'equals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "person", personIdentifier: "userId" },
            qualifier: { operator: "equals" },
            value: userId,
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate person 'userId' 'equals' correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "person", personIdentifier: "userId" },
            qualifier: { operator: "equals" },
            value: "wrong-user-id",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate device 'equals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "device", deviceType: "desktop" },
            qualifier: { operator: "equals" },
            value: "desktop",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate device 'notEquals' correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "device" }, // deviceType is missing
            qualifier: { operator: "notEquals" },
            value: "phone",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate segment 'userIsIn' correctly (true)", async () => {
      const otherSegmentId = "other-segment-id";
      const otherSegmentFilters: TBaseFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "premium",
          },
        },
      ];
      const otherSegmentPrisma = {
        ...mockSegmentPrisma,
        id: otherSegmentId,
        filters: otherSegmentFilters,
        surveys: [],
      };

      vi.mocked(prisma.segment.findUnique, { partial: true, deep: true }).mockImplementation(async (args) => {
        if (args?.where?.id === otherSegmentId) {
          return structuredClone(otherSegmentPrisma);
        }
        return null;
      });

      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "segment", segmentId: otherSegmentId },
            qualifier: { operator: "userIsIn" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;

      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: otherSegmentId } })
      );
    });

    test("should evaluate segment 'userIsNotIn' correctly (true)", async () => {
      const otherSegmentId = "other-segment-id-2";
      const otherSegmentFilters: TBaseFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
      ];
      const otherSegmentPrisma = {
        ...mockSegmentPrisma,
        id: otherSegmentId,
        filters: otherSegmentFilters,
        surveys: [],
      };

      vi.mocked(prisma.segment.findUnique, { partial: true, deep: true }).mockImplementation(async (args) => {
        if (args?.where?.id === otherSegmentId) {
          return structuredClone(otherSegmentPrisma);
        }
        return null;
      });

      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID to the resource object
            root: { type: "segment", segmentId: otherSegmentId },
            qualifier: { operator: "userIsNotIn" },
            value: "", // Value doesn't matter but schema expects it
          },
        },
      ] as TBaseFilters;

      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
      expect(prisma.segment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: otherSegmentId } })
      );
    });

    test("should throw ResourceNotFoundError if referenced segment in filter is not found", async () => {
      const nonExistentSegmentId = "non-existent-segment";

      // Mock findUnique to return null, which causes getSegment to throw
      vi.mocked(prisma.segment.findUnique, { partial: true, deep: true }).mockImplementation(async (args) => {
        if (args?.where?.id === nonExistentSegmentId) {
          return null;
        }
        // Mock return for other potential calls if necessary, or keep returning null
        return null;
      });

      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "segment", segmentId: nonExistentSegmentId },
            qualifier: { operator: "userIsIn" },
            value: "",
          },
        },
      ] as TBaseFilters;

      // Assert that calling evaluateSegment rejects with the specific error
      await expect(evaluateSegment(userData, filters)).rejects.toThrow(ResourceNotFoundError);

      // Verify findUnique was called as expected
      expect(prisma.segment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: nonExistentSegmentId } })
      );
    });

    test("should evaluate 'and' connector correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "premium",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate 'and' connector correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate 'or' connector correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "premium",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate 'or' connector correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should evaluate complex 'and'/'or' combination", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "free",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "age" },
            qualifier: { operator: "greaterThan" },
            value: 25,
          },
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate nested filters correctly (true)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "test@example.com",
          },
        },
        {
          id: createId(),
          connector: "and",
          resource: [
            // Nested group - resource array doesn't need an ID itself
            {
              id: createId(),
              connector: null,
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "plan" },
                qualifier: { operator: "equals" },
                value: "premium",
              },
            },
            {
              id: createId(),
              connector: "or",
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "age" },
                qualifier: { operator: "lessThan" },
                value: 20,
              },
            },
          ],
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(true);
    });

    test("should evaluate nested filters correctly (false)", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(), // Add ID
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "wrong@example.com",
          },
        },
        {
          id: createId(),
          connector: "or",
          resource: [
            // Nested group
            {
              id: createId(),
              connector: null,
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "plan" },
                qualifier: { operator: "equals" },
                value: "free",
              },
            },
            {
              id: createId(),
              connector: "and",
              resource: {
                id: createId(), // Add ID
                root: { type: "attribute", contactAttributeKey: "age" },
                qualifier: { operator: "greaterThan" },
                value: 40,
              },
            },
          ],
        },
      ] as TBaseFilters;
      const result = await evaluateSegment(userData, filters);
      expect(result).toBe(false);
    });

    test("should log and rethrow error during evaluation", async () => {
      const filters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            // Use 'age' (a number) with 'startsWith' (a string operator) to force a TypeError in compareValues
            root: { type: "attribute", contactAttributeKey: "age" },
            qualifier: { operator: "startsWith" },
            value: "3", // The value itself doesn't matter much here
          },
        },
      ] as TBaseFilters;

      // Now, evaluateAttributeFilter will call compareValues('30', '3', 'startsWith')
      // compareValues will attempt ('30' as string).startsWith('3'), which should throw a TypeError
      // This TypeError should be caught by the try...catch in evaluateSegment
      await expect(evaluateSegment(userData, filters)).rejects.toThrow(TypeError); // Expect a TypeError specifically
      expect(logger.error).toHaveBeenCalledWith(expect.any(TypeError), "Error evaluating segment");
    });
  });

  describe("holding the attribute keys a write's filters name (ENG-7746)", () => {
    const planFilters = [
      {
        id: "f_plan",
        connector: null,
        resource: {
          id: "r_plan",
          root: { type: "attribute", contactAttributeKey: "plan" },
          qualifier: { operator: "equals" },
          value: "pro",
        },
      },
    ] as unknown as TSegmentCreateInput["filters"];
    const keysFound = (...keys: string[]) =>
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(keys.map((key) => ({ key })) as never);
    const lockedKeys = () => vi.mocked(prisma.$queryRaw).mock.calls.at(-1)?.slice(1);
    /** The segment row the write rewrites, read `FOR NO KEY UPDATE` before its keys: `stored` is what it holds now. */
    const segmentRowHolds = (stored: unknown) =>
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ filters: stored }] as never);
    const rowLock = () => vi.mocked(prisma.$queryRaw).mock.calls[0];

    beforeEach(() => {
      vi.mocked(prisma.$queryRaw).mockReset();
      vi.mocked(prisma.$transaction).mockClear();
    });

    test("a shared create holds them in its transaction before the insert", async () => {
      keysFound("plan");
      vi.mocked(prisma.segment.create).mockResolvedValue(mockSegmentPrisma);

      await createSegment(
        { ...mockSegmentCreateInput, filters: planFilters },
        { expectedDirectoryId: directoryId }
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(lockedKeys()).toEqual([directoryId, ["plan"]]);
      expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.segment.create).mock.invocationCallOrder.at(-1)!
      );
    });

    test("a shared create naming a gone key is refused, writing nothing", async () => {
      keysFound();
      vi.mocked(prisma.segment.create).mockClear();

      await expect(
        createSegment(
          { ...mockSegmentCreateInput, filters: planFilters },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toThrow("Contact attribute key 'plan' was not found in this contact directory");
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("a survey's private save keeps a gone key its stored filters already name", async () => {
      segmentRowHolds(planFilters);
      keysFound();
      vi.mocked(prisma.segment.findUnique).mockResolvedValueOnce({
        id: segmentId,
        isPrivate: true,
        filters: planFilters,
      } as never);
      vi.mocked(prisma.segment.upsert).mockResolvedValue({ ...mockSegmentPrisma, isPrivate: true });

      await createSegment(
        {
          ...mockSegmentCreateInput,
          title: surveyId,
          isPrivate: true,
          surveyId,
          filters: planFilters,
        },
        { expectedDirectoryId: directoryId }
      );

      expect(rowLock().slice(1)).toEqual([segmentId]);
      expect(lockedKeys()).toEqual([directoryId, ["plan"]]);
      expect(prisma.segment.upsert).toHaveBeenCalled();
    });

    test("a survey's private save refuses a gone key a concurrent save dropped, read before its transaction", async () => {
      // Read before the transaction, the segment still named `plan`; its row, locked, no longer does.
      segmentRowHolds([]);
      keysFound();
      vi.mocked(prisma.segment.findUnique).mockResolvedValueOnce({
        id: segmentId,
        isPrivate: true,
        filters: planFilters,
      } as never);
      vi.mocked(prisma.segment.upsert).mockClear();

      await expect(
        createSegment(
          {
            ...mockSegmentCreateInput,
            title: surveyId,
            isPrivate: true,
            surveyId,
            filters: planFilters,
          },
          { expectedDirectoryId: directoryId }
        )
      ).rejects.toThrow("Contact attribute key 'plan' was not found in this contact directory");
      expect(prisma.segment.upsert).not.toHaveBeenCalled();
    });

    test("an update changing the filters runs in a transaction of its own and holds them", async () => {
      segmentRowHolds([]);
      keysFound("plan");
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      vi.mocked(prisma.segment.update).mockResolvedValue(mockSegmentPrisma);

      await updateSegment(segmentId, { filters: planFilters });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(rowLock().slice(1)).toEqual([segmentId]);
      expect(lockedKeys()).toEqual([directoryId, ["plan"]]);
    });

    test("an update refuses a gone key a concurrent save dropped from the row, whatever it read first", async () => {
      // Read before the transaction, the segment named `plan`; its row, locked, no longer does.
      vi.mocked(prisma.segment.findUnique).mockResolvedValue({ ...mockSegmentPrisma, filters: planFilters });
      segmentRowHolds([]);
      keysFound();
      vi.mocked(prisma.segment.update).mockClear();

      await expect(updateSegment(segmentId, { filters: planFilters })).rejects.toThrow(
        "Contact attribute key 'plan' was not found in this contact directory"
      );
      expect(prisma.segment.update).not.toHaveBeenCalled();
    });

    test("an update in a caller's transaction holds them there, and a rename locks nothing", async () => {
      vi.mocked(prisma.segment.findUnique).mockResolvedValue(mockSegmentPrisma);
      const tx = {
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([{ filters: [] }])
          .mockResolvedValueOnce([{ key: "plan" }]),
        // The current row is read through the transaction too, not the pool.
        segment: {
          findUnique: vi.fn().mockResolvedValue(mockSegmentPrisma),
          update: vi.fn().mockResolvedValue(mockSegmentPrisma),
        },
      };

      await updateSegment(segmentId, { filters: planFilters }, {}, tx as never);
      // The segment's row, then its keys.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(tx.segment.findUnique).toHaveBeenCalledTimes(1);
      expect(tx.segment.update).toHaveBeenCalledTimes(1);
      // Nothing in the caller's transaction reads through the pool.
      expect(prisma.segment.findUnique).not.toHaveBeenCalled();

      vi.mocked(prisma.segment.update).mockResolvedValue(mockSegmentPrisma);
      await updateSegment(segmentId, { title: "Renamed" });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });
});

describe("what a viewer reads of a segment's survey filters (ENG-7539)", () => {
  const VISIBLE = "clvisible0000000000000001";
  const HIDDEN = "clhidden00000000000000001";
  const WORKSPACE = "clworkspace00000000000001";
  const DIRECTORY = "cldirectory0000000000001";
  const visibleWhere = { OR: [{ visibility: "workspace" }] } as Prisma.SurveyWhereInput;
  const rule = (surveyIds: string[]): TBaseFilters => [
    {
      id: "clfilter0000000000000001",
      connector: null,
      resource: {
        id: "clresource00000000000001",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
      },
    },
  ];
  const valueOf = (filters: TBaseFilters) =>
    (filters[0].resource as { value: Record<string, unknown> }).value;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: VISIBLE }] as never);
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({
      id: DIRECTORY,
      matchingKey: "email",
    } as never);
  });

  test("keeps the surveys the viewer sees and counts the rest on the rule", async () => {
    const [segment] = await redactSegmentsForViewer([{ id: "s", filters: rule([VISIBLE, HIDDEN]) }], {
      workspaceId: WORKSPACE,
      visibleSurveyWhere: visibleWhere,
    });

    expect(valueOf(segment.filters)).toEqual(
      expect.objectContaining({ surveyIds: [VISIBLE], hiddenSurveyCount: 1 })
    );
  });

  test("leaves a rule whose surveys are all visible without a count", async () => {
    const [segment] = await redactSegmentsForViewer([{ id: "s", filters: rule([VISIBLE]) }], {
      workspaceId: WORKSPACE,
      directoryId: DIRECTORY,
      visibleSurveyWhere: visibleWhere,
    });

    expect(valueOf(segment.filters)).not.toHaveProperty("hiddenSurveyCount");
    expect(getWorkspaceContactDirectory).not.toHaveBeenCalled();
  });

  test("reads nothing for a viewer who sees every survey", async () => {
    const segments = [{ id: "s", filters: rule([HIDDEN]) }];

    await expect(
      redactSegmentsForViewer(segments, {
        workspaceId: WORKSPACE,
        visibleSurveyWhere: ALL_SEGMENT_SURVEY_REFS,
      })
    ).resolves.toBe(segments);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("redacts the segment a survey is targeted with, and leaves a survey without one alone", async () => {
    const survey = { id: "survey", segment: { filters: rule([HIDDEN]) } as unknown as TSegment };
    const redacted = await redactSurveySegmentForViewer(survey, {
      workspaceId: WORKSPACE,
      visibleSurveyWhere: visibleWhere,
    });

    expect(valueOf(redacted.segment.filters)).toEqual(
      expect.objectContaining({ surveyIds: [], hiddenSurveyCount: 1 })
    );
    const none = { id: "survey", segment: null };
    await expect(
      redactSurveySegmentForViewer(none, { workspaceId: WORKSPACE, visibleSurveyWhere: visibleWhere })
    ).resolves.toBe(none);
  });

  // A Restricted survey of a sibling workspace the viewer can't see must not stay in what they read.
  test("keeps another workspace's survey on the same directory only if the viewer may see it, in one query", async () => {
    await getVisibleFilterSurveyIds([VISIBLE, HIDDEN, VISIBLE, "not an id"], {
      workspaceIds: [WORKSPACE],
      directoryId: DIRECTORY,
      visibleSurveyWhere: visibleWhere,
    });

    expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [VISIBLE, HIDDEN] },
        OR: [
          { AND: [{ workspaceId: { in: [WORKSPACE] } }, visibleWhere] },
          {
            AND: [
              { workspaceId: { notIn: [WORKSPACE] }, workspace: { contactDirectoryId: DIRECTORY } },
              visibleWhere,
            ],
          },
        ],
      },
      select: { id: true },
    });
  });

  test("reads no other workspace's survey when the workspace has no directory", async () => {
    await getVisibleFilterSurveyIds([VISIBLE], {
      workspaceIds: [WORKSPACE],
      directoryId: null,
      visibleSurveyWhere: visibleWhere,
    });

    expect(vi.mocked(prisma.survey.findMany).mock.calls[0][0]?.where?.OR).toEqual([
      { AND: [{ workspaceId: { in: [WORKSPACE] } }, visibleWhere] },
    ]);
  });

  test("names the Restricted surveys among the ids, by their stored visibility, in the caller's scope", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: HIDDEN }] as never);
    const scope = { workspaceIds: ["clworkspace00000000000001"], directoryId: "cldirectory0000000000001" };

    await expect(getRestrictedSurveyIds([VISIBLE, HIDDEN, "not an id"], scope)).resolves.toEqual([HIDDEN]);
    // CodeRabbit 4928619113: a survey of another organization or directory answers nothing about itself.
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [VISIBLE, HIDDEN] },
        visibility: "restricted",
        OR: [
          { workspaceId: { in: ["clworkspace00000000000001"] } },
          { workspace: { contactDirectoryId: "cldirectory0000000000001" } },
        ],
      },
      select: { id: true },
    });
    await expect(getRestrictedSurveyIds([], scope)).resolves.toEqual([]);
  });

  test("without a directory, looks in the workspaces alone", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([] as never);

    await getRestrictedSurveyIds([HIDDEN], {
      workspaceIds: ["clworkspace00000000000001"],
      directoryId: null,
    });
    expect(prisma.survey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: [{ workspaceId: { in: ["clworkspace00000000000001"] } }] }),
      })
    );
  });
});
