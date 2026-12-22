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
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters, TSegmentUpdateInput } from "@formbricks/types/segment";
import { validateInputs } from "@/lib/utils/validate";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { SegmentSurveysChangedError } from "./segment-errors";
import { PrismaSegment, getSegmentsByAttributeKey, selectSegment, updateSegment } from "./segments";

const attributeKey = "email";

describe("Segment Service Tests", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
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
});
