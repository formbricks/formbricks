import {
  directoryId,
  mockSegment,
  mockSegmentPrisma,
  segmentId,
  surveyId,
  workspaceId,
} from "./__mocks__/segments-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import {
  ALL_SEGMENT_SURVEY_REFS,
  PrismaSegment,
  getPrivateSegmentFilters,
  getSegment,
  getSegments,
  getSegmentsByIds,
  selectSegment,
  transformPrismaSegment,
} from "./segments";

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
    const segmentWorkspaceId = "workspace-1";

    test("reads only the filters of the given ids the workspace reaches, in one query", async () => {
      const filters = [{ id: "filter-1" }] as unknown as TBaseFilters;
      vi.mocked(prisma.segment.findMany).mockResolvedValue([
        { id: "segment-1", filters: [] },
        { id: "segment-2", filters },
      ] as unknown as Awaited<ReturnType<typeof prisma.segment.findMany>>);

      await expect(getSegmentsByIds(["segment-1", "segment-2"], segmentWorkspaceId)).resolves.toEqual([
        { id: "segment-1", filters: [] },
        { id: "segment-2", filters },
      ]);
      expect(prisma.segment.findMany).toHaveBeenCalledTimes(1);
      // Decision 24: its directory's shared segments, whichever workspace made them, and its own private ones.
      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["segment-1", "segment-2"] },
          directoryId: "directory-id-mock",
          OR: [{ isPrivate: false }, { workspaceId: segmentWorkspaceId }],
        },
        select: { id: true, filters: true },
      });
    });

    test("reads a workspace's own segments while it has no directory", async () => {
      vi.mocked(getWorkspaceContactDirectory).mockResolvedValueOnce(null);
      vi.mocked(prisma.segment.findMany).mockResolvedValue([]);

      await getSegmentsByIds(["segment-1"], segmentWorkspaceId);

      expect(prisma.segment.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["segment-1"] }, workspaceId: segmentWorkspaceId, directoryId: null },
        select: { id: true, filters: true },
      });
    });

    test("maps a Prisma failure to DatabaseError", async () => {
      vi.mocked(prisma.segment.findMany).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("boom", { code: "P1", clientVersion: "5" })
      );

      await expect(getSegmentsByIds(["segment-1"], segmentWorkspaceId)).rejects.toThrow(DatabaseError);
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
});
