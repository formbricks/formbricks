import {
  directoryId,
  mockSegment,
  mockSegmentPrisma,
  segmentId,
  surveyId,
  workspaceId,
} from "./__mocks__/segments-setup";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import { TBaseFilter } from "@formbricks/types/segment";
import { getSurvey } from "@/lib/survey/service";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE } from "./segment-errors";
import {
  cloneSegment,
  deleteSegment,
  getSurveyIdsTargetedThroughNesting,
  resetSegmentInSurvey,
  selectSegment,
} from "./segments";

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
});
