import { memberActor, mockMemberUserId, mockSegmentId, mockWorkspaceId } from "./__mocks__/contacts-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ValidationError } from "@formbricks/types/errors";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { collaboratorSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE,
  SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE,
} from "@/modules/ee/contacts/lib/personal-link-errors";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { getSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { getSegmentContactsForWorkspace } from "./contacts";

const adminActor: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: true,
  kind: "user",
  userId: "owner-user-1",
};

describe("Contacts Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The guards every read of a segment's contacts for a survey passes, such as "Invite a segment".
  describe("getSegmentContactsForWorkspace", () => {
    // Decision 24: a shared segment made in another workspace of the survey's directory is the survey's
    // to use, even once that workspace is deleted; its contacts are read in the directory.
    test("reads a shared segment another workspace of the directory made", async () => {
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: null,
        directoryId: `dir-${mockWorkspaceId}`,
      });
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: {} },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true }).mockResolvedValue([]);

      await expect(
        getSegmentContactsForWorkspace(mockSegmentId, mockWorkspaceId, memberActor)
      ).resolves.toEqual([]);
      expect(segmentFilterToPrismaQuery).toHaveBeenCalledWith(
        mockSegmentId,
        [],
        `dir-${mockWorkspaceId}`,
        mockWorkspaceId
      );
    });

    test("throws when the segment belongs to a different workspace than the survey (cross-tenant guard)", async () => {
      // Survey is in workspace A, segment is in workspace B. The caller was only
      // authorized against the survey's workspace, so reading the segment's
      // contacts would leak another workspace's PII. Must reject before any
      // contact is read.
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: "workspace-B",
        directoryId: "dir-workspace-B",
      });

      await expect(getSegmentContactsForWorkspace(mockSegmentId, "workspace-A", memberActor)).rejects.toThrow(
        ValidationError
      );
      // Message is a stable error code the client maps to a localized string.
      await expect(getSegmentContactsForWorkspace(mockSegmentId, "workspace-A", memberActor)).rejects.toThrow(
        SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE
      );

      // No contacts should have been queried for the foreign segment.
      expect(prisma.contact.findMany).not.toHaveBeenCalled();
    });

    describe("survey visibility of the segment's filters (ENG-6870)", () => {
      const restrictedSurveyId = "clrestricted00000000000001";
      const visibleSurveyId = "clvisible000000000000000001";
      const destinationSurveyId = "cldestination000000000001";
      const within = { amount: 30, unit: "days" } as const;

      const completed = (id: string, surveyScope: "any" | "specific", surveyIds: string[] = []) => ({
        id,
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope, surveyIds, within },
      });

      /** Completed any survey, but not two the member can see. */
      const anyScopeFilters = [
        { id: "f1", connector: null, resource: completed("i1", "any") },
        {
          id: "f2",
          connector: "and",
          resource: {
            ...completed("i2", "specific", [visibleSurveyId, destinationSurveyId]),
            qualifier: { operator: "haveNotCompleted" },
          },
        },
      ];
      const specificFilters = [
        { id: "f1", connector: null, resource: completed("i1", "specific", [restrictedSurveyId]) },
      ];

      const segmentWith = (filters: unknown, id = mockSegmentId) =>
        ({ id, filters, workspaceId: mockWorkspaceId, directoryId: `dir-${mockWorkspaceId}` }) as Awaited<
          ReturnType<typeof getSegment>
        >;

      /** Whatever reached the contact query would reach the caller. */
      const mockSegmentContacts = () => {
        vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
          ok: true,
          data: { whereClause: { workspaceId: mockWorkspaceId } },
        } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
        vi.mocked(prisma.contact.findMany).mockResolvedValue([
          { id: "contact-restricted-respondent", attributes: [] },
        ] as unknown as Awaited<ReturnType<typeof prisma.contact.findMany>>);
      };

      /** The clause a member's hidden surveys are found by: restricted, owned by someone else, not shared. */
      const memberHiddenSurveyWhere = {
        AND: [
          expect.objectContaining({ OR: expect.arrayContaining([{ visibility: "restricted" }]) }),
          { OR: [{ ownerId: null }, { ownerId: { not: mockMemberUserId } }] },
          { NOT: collaboratorSurveyWhere(mockMemberUserId) },
        ],
      };

      beforeEach(() => {
        mockSegmentContacts();
      });

      test("refuses a member a segment that names a restricted survey they can't see", async () => {
        vi.mocked(getSegment).mockResolvedValue(segmentWith(specificFilters));
        vi.mocked(prisma.survey.findFirst).mockResolvedValue({ id: restrictedSurveyId } as Awaited<
          ReturnType<typeof prisma.survey.findFirst>
        >);

        await expect(
          getSegmentContactsForWorkspace(mockSegmentId, mockWorkspaceId, memberActor)
        ).rejects.toThrow(new ValidationError(SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE));

        expect(prisma.survey.findFirst).toHaveBeenCalledWith({
          where: {
            id: { in: [restrictedSurveyId] },
            AND: [memberHiddenSurveyWhere],
          },
          select: { id: true },
        });
        expect(prisma.contact.findMany).not.toHaveBeenCalled();
      });

      // `any` scope only reads workspace-visible surveys (see `isWorkspaceVisibleForAnyScope`), so the
      // fatigue-style rule stays usable by a member and names no survey to check.
      test("lets a member use an `any`-scope segment without a visibility lookup", async () => {
        vi.mocked(getSegment).mockResolvedValue(segmentWith(anyScopeFilters));

        const result = await getSegmentContactsForWorkspace(mockSegmentId, mockWorkspaceId, memberActor);

        expect(result).toHaveLength(1);
        // The specific ids next to `any` are the only ones checked.
        expect(prisma.survey.findFirst).toHaveBeenCalledOnce();
        expect(prisma.survey.findFirst).toHaveBeenCalledWith({
          where: {
            id: { in: [visibleSurveyId, destinationSurveyId] },
            AND: [memberHiddenSurveyWhere],
          },
          select: { id: true },
        });
      });

      test("follows nested segment filters to the restricted survey they read", async () => {
        const nestedSegmentId = "clnestedsegment00000000001";
        vi.mocked(getSegment).mockImplementation((id: string) =>
          Promise.resolve(
            id === nestedSegmentId
              ? segmentWith(specificFilters, nestedSegmentId)
              : segmentWith([
                  {
                    id: "f1",
                    connector: null,
                    resource: {
                      id: "s1",
                      root: { type: "segment", segmentId: nestedSegmentId },
                      qualifier: { operator: "userIsIn" },
                      value: nestedSegmentId,
                    },
                  },
                ])
          )
        );
        vi.mocked(prisma.survey.findFirst).mockResolvedValue({ id: restrictedSurveyId } as Awaited<
          ReturnType<typeof prisma.survey.findFirst>
        >);

        await expect(
          getSegmentContactsForWorkspace(mockSegmentId, mockWorkspaceId, memberActor)
        ).rejects.toThrow(SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE);
        expect(prisma.survey.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ id: { in: [restrictedSurveyId] } }),
          })
        );
        expect(prisma.contact.findMany).not.toHaveBeenCalled();
      });

      test("reads the contacts for an organization owner without a visibility query", async () => {
        vi.mocked(getSegment).mockResolvedValue(segmentWith(specificFilters));

        const result = await getSegmentContactsForWorkspace(mockSegmentId, mockWorkspaceId, adminActor);

        expect(result).toHaveLength(1);
        expect(prisma.survey.findFirst).not.toHaveBeenCalled();
      });
    });
  });
});
