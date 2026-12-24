import {
  directoryId,
  mockSegment,
  mockSegmentCreateInput,
  mockSegmentPrisma,
  segmentId,
  surveyId,
  workspaceId,
} from "./__mocks__/segments-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError } from "@formbricks/types/errors";
import { TSegmentCreateInput } from "@formbricks/types/segment";
import { validateInputs } from "@/lib/utils/validate";
import {
  ContactDirectoryMissingError,
  getWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { SegmentSurveysChangedError } from "./segment-errors";
import { createSegment, selectSegment } from "./segments";

describe("Segment Service Tests", () => {
  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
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
});
