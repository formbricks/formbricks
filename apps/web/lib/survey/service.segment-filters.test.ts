import {
  OWN_PRIVATE_SEGMENT,
  draftSurveyWithOwnPrivateSegment,
  mockDirectoryId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { createId } from "@paralleldrive/cuid2";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import { MAX_RAW_FILTER_NESTING, MAX_SEGMENT_FILTER_DEPTH } from "@formbricks/types/segment";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { updateSurveyInternal } from "./service";

describe("Tests for updateSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  describe("Sad Path", () => {
    // Locks the draft UX the bounds check must not regress: a half-built (semantically invalid,
    // within-bounds) filter tree still saves when validation is skipped.
    test("still saves a draft whose segment filters are within bounds but semantically invalid", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValueOnce({
        directoryId: mockDirectoryId,
      });
      vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        status: "draft",
      });

      // Fails ZSegmentFilters (junk leaf shape, non-cuid id) but is far inside every tree bound.
      const halfBuiltFilters = [{ id: "f1", connector: null, resource: { root: { type: "attribute" } } }];

      await updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "draft",
          type: "app",
          segment: { ...OWN_PRIVATE_SEGMENT, filters: halfBuiltFilters },
        } as never,
        true
      );

      expect(prisma.segment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: OWN_PRIVATE_SEGMENT.id }),
          data: { filters: halfBuiltFilters },
        })
      );
    });

    describe("advanced targeting on a survey save (ENG-7267)", () => {
      const SEGMENT_ID = "clownsegment000000000001";
      const attributeFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "a@b.com",
          },
        },
      ];
      const selfReferencingFilters = [
        {
          id: createId(),
          connector: null,
          resource: {
            id: createId(),
            root: { type: "segment", segmentId: SEGMENT_ID },
            qualifier: { operator: "userIsIn" },
            value: SEGMENT_ID,
          },
        },
      ];
      const SHARED_SEGMENT_ID = createId();
      // The stored survey's own private segment, as `getSurvey` reads it (connected surveys as `{ id }`).
      const ownSegment = (filters: unknown) => ({
        id: SEGMENT_ID,
        title: updateSurveyInput.id,
        description: null,
        isPrivate: true,
        filters,
        workspaceId: updateSurveyInput.workspaceId,
        surveys: [{ id: updateSurveyInput.id }],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const save = (filters: unknown) =>
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: SEGMENT_ID,
              title: updateSurveyInput.id,
              description: null,
              isPrivate: true,
              filters,
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [updateSurveyInput.id],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as TSurvey,
          true
        );

      beforeEach(() => {
        // Since ENG-6957 a save writes filters only to the survey's own private segment, so that is the
        // segment these tests save through.
        prisma.survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: ownSegment([]),
        } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);
        prisma.segment.findUnique.mockResolvedValueOnce({
          directoryId: mockDirectoryId,
          workspaceId: updateSurveyInput.workspaceId,
        } as unknown as Awaited<ReturnType<typeof prisma.segment.findUnique>>);
        prisma.survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" } as never);
      });

      test("refuses new filters when the organization has no Contacts licence", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);

        await expect(save(attributeFilters)).rejects.toThrow(OperationNotAllowedError);

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("saves new filters when the organization has the Contacts licence", async () => {
        await save(attributeFilters);

        expect(getIsContactsEnabled).toHaveBeenCalledWith(mockOrganizationOutput.id);
        expect(prisma.segment.updateMany).toHaveBeenCalled();
      });

      test("refuses filters that add a nested private segment, even as a malformed node (ENG-7269)", async () => {
        const privateSegmentId = "clprivatesegment000000001";
        prisma.segment.findMany.mockResolvedValue([
          { id: privateSegmentId, isPrivate: true, filters: [] },
        ] as never);

        await expect(save([{ type: "segment", segmentId: privateSegmentId }])).rejects.toThrow(
          "A segment filter can't use a survey's own targeting segment"
        );
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses changed filters while another segment nests the survey's segment (ENG-7269)", async () => {
        prisma.$queryRaw.mockResolvedValue([{ nested: true }]);

        await expect(save(attributeFilters)).rejects.toThrow(
          "This survey's targeting is used inside another segment, so changing it would change other surveys' targeting. Remove it from that segment first."
        );
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("keeps saving without asking for the licence when the filters are empty", async () => {
        await save([]);

        expect(getIsContactsEnabled).not.toHaveBeenCalled();
        expect(prisma.segment.updateMany).toHaveBeenCalled();
      });

      test("keeps saving unchanged filters after the licence lapsed", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValue(false);
        prisma.survey.findUnique.mockReset();
        prisma.survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: ownSegment(attributeFilters),
        } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);

        await save(attributeFilters);

        expect(getIsContactsEnabled).not.toHaveBeenCalled();
        expect(prisma.segment.updateMany).toHaveBeenCalled();
      });

      test("refuses a self-reference nested in a group, and one inside filters that fail the schema", async () => {
        const nested = [{ id: createId(), connector: null, resource: selfReferencingFilters }];
        await expect(save(nested)).rejects.toThrow("Recursive segment filter is not allowed");

        prisma.survey.findUnique.mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
          segment: ownSegment([]),
        } as unknown as Awaited<ReturnType<typeof prisma.survey.findUnique>>);
        prisma.segment.findUnique.mockResolvedValueOnce({
          directoryId: mockDirectoryId,
          workspaceId: updateSurveyInput.workspaceId,
        } as unknown as Awaited<ReturnType<typeof prisma.segment.findUnique>>);
        const malformed = [
          ...selfReferencingFilters,
          { id: "junk", resource: { root: { type: "attribute" } } },
        ];
        await expect(save(malformed)).rejects.toThrow("Recursive segment filter is not allowed");
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("asks for the licence when half-built draft filters change", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);
        const halfBuilt = [{ id: "f1", connector: null, resource: { root: { type: "attribute" } } }];

        await expect(save(halfBuilt)).rejects.toThrow(OperationNotAllowedError);
        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      // Since ENG-6957, linking another segment makes the survey take on that segment's stored filters,
      // whatever filters the client sends with it, so the licence is asked on those.
      test("refuses linking a shared segment with stored filters without the licence, whatever filters are sent", async () => {
        vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);
        prisma.segment.findFirst.mockResolvedValue({
          isPrivate: false,
          filters: attributeFilters,
        } as unknown as Awaited<ReturnType<typeof prisma.segment.findFirst>>);

        const link = updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: {
              id: SHARED_SEGMENT_ID,
              title: "shared",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [updateSurveyInput.id],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          true
        );

        await expect(link).rejects.toThrow(OperationNotAllowedError);
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses filters that name their own segment", async () => {
        await expect(save(selfReferencingFilters)).rejects.toThrow("Recursive segment filter is not allowed");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test("refuses an over-deep draft filter tree before walking it", async () => {
        // Deep enough to overflow a recursive walk; the iterative bounds check must refuse it first.
        let deep: unknown = attributeFilters;
        for (let level = 0; level < MAX_SEGMENT_FILTER_DEPTH * 400; level++) {
          deep = [{ id: createId(), connector: null, resource: deep }];
        }

        await expect(save(deep)).rejects.toThrow("nested too deeply");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses an over-deep malformed array, which is not a filter group", async () => {
        let deep: unknown = [];
        for (let level = 0; level < MAX_SEGMENT_FILTER_DEPTH * 400; level++) deep = [deep];

        await expect(save(deep)).rejects.toThrow("nested too deeply");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses a resource-object chain that the array measure cannot see", async () => {
        let resource: unknown = { root: { type: "attribute" } };
        for (let level = 0; level < 20_000; level++) resource = { resource };

        await expect(save([{ id: createId(), connector: null, resource }])).rejects.toThrow(
          "nested too deeply"
        );

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses a draft whose filters are not an array", async () => {
        await expect(save("junk")).rejects.toThrow("Invalid user segment filters");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses null draft filters instead of writing them raw", async () => {
        await expect(save(null)).rejects.toThrow("Invalid user segment filters");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses deeply nested filter values before the equality check", async () => {
        // The draft save compares the tree with `isDeepStrictEqual`, which recurses: a deep value must be
        // refused by the bounds before it reaches that comparison.
        let value: unknown = "x";
        for (let level = 0; level <= MAX_RAW_FILTER_NESTING; level++) value = { value };
        const filters = [{ ...attributeFilters[0], resource: { ...attributeFilters[0].resource, value } }];

        await expect(save(filters)).rejects.toThrow("values are nested too deeply");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });

      test("refuses an indirect recursion hidden in filters that fail the schema", async () => {
        const otherSegmentId = createId();
        const referenceToThisSegment = [
          {
            id: createId(),
            connector: null,
            resource: { root: { type: "segment", segmentId: SEGMENT_ID } },
          },
        ];
        prisma.segment.findMany.mockResolvedValueOnce([
          { id: otherSegmentId, filters: referenceToThisSegment },
        ] as never);

        const malformed = [
          {
            id: createId(),
            connector: null,
            resource: { root: { type: "segment", segmentId: otherSegmentId } },
          },
          { id: "junk", resource: { root: { type: "attribute" } } },
        ];

        await expect(save(malformed)).rejects.toThrow("Recursive segment filter is not allowed");

        expect(prisma.segment.updateMany).not.toHaveBeenCalled();
      });
    });
  });
});
