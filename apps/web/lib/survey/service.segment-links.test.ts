import {
  OWN_PRIVATE_SEGMENT,
  draftSurveyWithOwnPrivateSegment,
  mockDirectoryId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError } from "@formbricks/types/errors";
import { MAX_SEGMENT_FILTERS_PER_TREE } from "@formbricks/types/segment";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import { SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE } from "@/modules/ee/contacts/segments/lib/segment-errors";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { SurveySegmentChangedError, updateSurveyInternal } from "./service";

describe("Tests for updateSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  describe("Sad Path", () => {
    // ENG-6957: a segment other surveys use is edited through the segment endpoints, which hold
    // `workspace.write`; nor does a save write a segment the survey is not on.
    test.each([
      ["a shared segment the survey is on", { isPrivate: false }],
      [
        "a private segment another survey also uses",
        { surveys: [{ id: updateSurveyInput.id }, { id: "clothersurvey00000000001" }] },
      ],
    ])("does not write %s", async (_case, overrides) => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(
        draftSurveyWithOwnPrivateSegment(overrides)
      );
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
        true
      );

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    test("does not write a segment the survey is not on, nor link it unless segment.surveys names it", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: { ...OWN_PRIVATE_SEGMENT, id: "clotherssegment000000001", surveys: [] },
        } as never,
        true
      );

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.segment.findUnique).toHaveBeenCalledTimes(1); // the workspace guard only
      expect(prisma.segment.findFirst).not.toHaveBeenCalled();
    });

    test("ignores a segment without an id, even one that names the survey", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: { ...OWN_PRIVATE_SEGMENT, id: undefined, surveys: [updateSurveyInput.id] },
        } as never,
        true
      );

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.segment.findUnique).not.toHaveBeenCalled();
      expect(prisma.segment.findFirst).not.toHaveBeenCalled();
    });

    test("refuses the save when the own segment changed since it was read", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      prisma.segment.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
          true
        )
      ).rejects.toThrow(SurveySegmentChangedError);
      // Refused inside the save's transaction, so the survey's write rolls back with it.
      await expect(vi.mocked(prisma.$transaction).mock.results[0].value).rejects.toThrow(
        SurveySegmentChangedError
      );
    });

    test("keeps a failed segment write's error, which can quote the filters, off the thrown one", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      prisma.segment.updateMany.mockRejectedValueOnce(new Error("filters: secret-attribute-value"));

      const error: unknown = await updateSurveyInternal(
        { ...updateSurveyInput, status: "draft", type: "app", segment: OWN_PRIVATE_SEGMENT } as never,
        true
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Error updating survey");
      expect(error).not.toHaveProperty("cause");
    });

    test("links the survey to a shared segment that segment.surveys names it on", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).segment.findFirst.mockResolvedValueOnce({ isPrivate: false, filters: [] });
      mockedPrisma(prisma).survey.update.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: {
            ...OWN_PRIVATE_SEGMENT,
            id: "clsharedsegment000000001",
            isPrivate: false,
            surveys: [updateSurveyInput.id, "clvictimsurvey0000000001"],
          },
        } as never,
        true
      );

      expect(prisma.survey.update).toHaveBeenCalledWith({
        where: { id: updateSurveyInput.id, workspaceId: updateSurveyInput.workspaceId },
        data: {
          segment: {
            connect: {
              id: "clsharedsegment000000001",
              isPrivate: false,
              directoryId: mockDirectoryId,
            },
          },
        },
        select: { id: true },
      });
      // The target is looked up inside the survey workspace's directory (decision 24).
      expect(prisma.segment.findFirst).toHaveBeenCalledWith({
        where: { id: "clsharedsegment000000001", directoryId: mockDirectoryId },
        select: { isPrivate: true, filters: true },
      });
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    test("refuses to link the survey to another survey's private segment", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      mockedPrisma(prisma).segment.findFirst.mockResolvedValueOnce({ isPrivate: true, filters: [] });

      await expect(
        updateSurveyInternal(
          // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              ...OWN_PRIVATE_SEGMENT,
              id: "clotherssegment000000001",
              surveys: [updateSurveyInput.id],
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    // ENG-6957: leaving app targeting acts on the segment the survey is stored with, not on the one the
    // client sent, and keeps a private segment another survey still uses.
    test("leaving app targeting unlinks the stored segment and deletes it only when unused", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      prisma.survey.updateMany.mockResolvedValueOnce({ count: 1 });
      mockedPrisma(prisma).survey.update.mockResolvedValue({ ...mockSurveyOutput, status: "draft" });

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "link",
          segment: { ...OWN_PRIVATE_SEGMENT, id: "clotherssegment000000001" },
        } as never,
        true
      );

      // The client's segment id is not even looked up: the stored segment decides.
      expect(prisma.segment.findUnique).not.toHaveBeenCalled();
      expect(prisma.survey.updateMany).toHaveBeenCalledWith({
        where: {
          id: updateSurveyInput.id,
          workspaceId: updateSurveyInput.workspaceId,
          segmentId: OWN_PRIVATE_SEGMENT.id,
        },
        data: { segmentId: null },
      });
      // One guarded DELETE: private, no survey left, and (ENG-7269) no other segment nesting it. The other
      // raw call is the survey lock a save writing a link survey takes (no Pop-up may show it).
      const segmentDeletes = vi
        .mocked(prisma.$executeRaw)
        .mock.calls.filter((call) => call.slice(1).includes(OWN_PRIVATE_SEGMENT.id));
      expect(segmentDeletes).toHaveLength(1);
      expect(segmentDeletes[0].slice(1)).toEqual(
        expect.arrayContaining([OWN_PRIVATE_SEGMENT.id, updateSurveyInput.workspaceId])
      );
      expect(prisma.segment.delete).not.toHaveBeenCalled();
    });

    test("leaving app targeting refuses when the survey moved to another segment since it was read", async () => {
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      prisma.survey.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", type: "link", segment: null } as never,
          true
        )
      ).rejects.toThrow(SurveySegmentChangedError);
      expect(prisma.segment.deleteMany).not.toHaveBeenCalled();
      // Refused inside the save's transaction, so the survey's write rolls back with it.
      await expect(vi.mocked(prisma.$transaction).mock.results[0].value).rejects.toThrow(
        SurveySegmentChangedError
      );
    });

    // ENG-7561: an app survey saved without a segment is linked to a private segment that no other survey
    // uses, never to a shared one, or one of other surveys, that holds its id as title.
    describe("an app survey saved without a segment (ENG-7561)", () => {
      const switchToApp = () =>
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", type: "app", segment: null } as never,
          true
        );
      const connectOrCreateOf = () =>
        vi
          .mocked(prisma.survey.update)
          .mock.calls.map(([args]) => (args.data as { segment?: { connectOrCreate?: unknown } }).segment)
          .find((segment) => segment?.connectOrCreate)?.connectOrCreate as {
          where: Record<string, unknown>;
          create: Record<string, unknown>;
        };

      beforeEach(() => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: null,
        });
        // The survey row is written first; the segment link is the update after it.
        vi.mocked(prisma.survey.update).mockResolvedValueOnce(mockSurveyOutput);
        vi.mocked(prisma.survey.update).mockResolvedValue(mockSurveyOutput);
        vi.mocked(prisma.segment.findMany).mockResolvedValue([]);
      });

      test("connects only a private segment of its own, or creates one", async () => {
        await switchToApp();

        const { where, create } = connectOrCreateOf();
        expect(where).toMatchObject({
          directoryId_title: { directoryId: mockDirectoryId, title: updateSurveyInput.id },
          isPrivate: true,
          surveys: { every: { id: updateSurveyInput.id } },
        });
        expect(create).toMatchObject({ title: updateSurveyInput.id, isPrivate: true, filters: [] });
      });

      test.each([
        ["a shared segment", { isPrivate: false, directoryId: mockDirectoryId, surveys: [] }],
        [
          "a private segment another survey uses",
          { isPrivate: true, directoryId: mockDirectoryId, surveys: [{ id: "other" }] },
        ],
        [
          "a private segment of another directory (the previous release's workspace index)",
          { isPrivate: true, directoryId: "other-directory", surveys: [] },
        ],
      ])(
        "is refused, as input, before any segment write, when %s holds its id as title",
        async (_label, holder) => {
          mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([holder]);

          await expect(switchToApp()).rejects.toThrow(
            new InvalidInputError(SURVEY_ID_TITLE_HELD_BY_OTHER_SEGMENT_MESSAGE)
          );
          expect(connectOrCreateOf()).toBeUndefined();
          expect(vi.mocked(prisma.segment.findMany).mock.calls.at(-1)?.[0]).toMatchObject({
            where: {
              title: updateSurveyInput.id,
              OR: [{ workspaceId: mockSurveyOutput.workspaceId }, { directoryId: mockDirectoryId }],
            },
          });
        }
      );

      test("in a workspace without a directory, looks only by workspace and takes its own segment left in a former directory", async () => {
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
        mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([
          {
            isPrivate: true,
            directoryId: "former-directory",
            workspaceId: mockSurveyOutput.workspaceId,
            surveys: [],
          },
        ]);

        await switchToApp();

        expect(vi.mocked(prisma.segment.findMany).mock.calls.at(-1)?.[0]).toMatchObject({
          where: { title: updateSurveyInput.id, OR: [{ workspaceId: mockSurveyOutput.workspaceId }] },
        });
        expect(connectOrCreateOf().where).toMatchObject({
          workspaceId_title: { workspaceId: mockSurveyOutput.workspaceId, title: updateSurveyInput.id },
        });
      });

      test("takes its own private segment, no other survey on it", async () => {
        mockedPrisma(prisma).segment.findMany.mockResolvedValueOnce([
          { isPrivate: true, directoryId: mockDirectoryId, surveys: [] },
        ]);

        await switchToApp();

        expect(connectOrCreateOf()).toBeDefined();
      });

      test("answers a clash on a title it read as free as a concurrent save (409), not as input", async () => {
        vi.mocked(prisma.survey.update).mockReset();
        vi.mocked(prisma.survey.update)
          .mockResolvedValueOnce(mockSurveyOutput)
          .mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
              code: "P2002",
              clientVersion: "test",
            })
          );

        await expect(switchToApp()).rejects.toThrow(SurveySegmentChangedError);
      });

      test("keeps any other write failure what it was", async () => {
        const lost = new Error("connection lost");
        vi.mocked(prisma.survey.update).mockReset();
        vi.mocked(prisma.survey.update).mockResolvedValueOnce(mockSurveyOutput).mockRejectedValueOnce(lost);

        const failure = await switchToApp().catch((error: unknown) => error);

        expect(failure).toBe(lost);
      });
    });

    // ENG-2305: the draft save (skipValidation=true) deliberately skips full semantic validation,
    // but the filter tree BOUNDS must hold unconditionally — an over-bounds tree persisted through
    // a draft would break every consumer that parses the row back (publish validation, clone,
    // evaluation).
    test("rejects an over-bounds segment filter tree even when validation is skipped (draft save)", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      }); // segment belongs to the survey's workspace (passes the segment guard)

      // One node over the tree-wide cap. Junk-shaped on purpose: the bounds walk counts raw nodes
      // without requiring valid filter shapes, exactly what an unvalidated draft can carry.
      const overBoundsFilters = Array.from({ length: MAX_SEGMENT_FILTERS_PER_TREE + 1 }, (_, index) => ({
        id: `f_${index}`,
        connector: index === 0 ? null : "and",
        resource: {},
      }));

      await expect(
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: "clownsegment000000000001",
              title: "seg",
              description: null,
              isPrivate: false,
              filters: overBoundsFilters,
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as unknown as Parameters<typeof updateSurveyInternal>[0],
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });
});
