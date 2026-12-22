import {
  MEMBER_TARGETING_ACTOR,
  OWNER_TARGETING_ACTOR,
  WORKSPACE_CREATION_FACTS,
  mockActionClasses,
  mockCreateSurveyInput,
  mockDirectoryId,
  mockWorkspaceId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import { TSurveyFollowUp } from "@formbricks/types/surveys/follow-up";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { holdSegmentFilterAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import { mockOrganizationOutput, mockSurveyOutput } from "./__mock__/survey.mock";
import { createSurvey } from "./service";

describe("Tests for createSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValue(mockActionClasses as TActionClass[]);
    // `createSurvey` re-reads the survey after reconciling its Embedded Data rows (ENG-2412), so the
    // mock has to answer that read too. Echoing whatever the test made `survey.create` resolve to
    // keeps each test's own fixture the single source of truth for the created shape.
    prisma.survey.findUniqueOrThrow.mockImplementation((async () => {
      const created: unknown = prisma.survey.create.mock.results.at(-1)?.value;
      const value: unknown = created instanceof Promise ? await created : created;
      return value;
    }) as never);
  });

  describe("Happy Path", () => {
    test("creates a private segment for app surveys", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        type: "app",
      });

      vi.mocked(prisma.segment.create, { partial: true }).mockResolvedValueOnce({
        id: "segment-123",
        workspaceId: mockWorkspaceId,
        title: mockSurveyOutput.id,
        isPrivate: true,
        filters: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          type: "app",
        },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.segment.create).toHaveBeenCalled();
      expect(prisma.survey.update).toHaveBeenCalled();
    });

    // ENG-6870: a new app survey's targeting may only read surveys its creator can see.
    // Decision 3: filters target contacts, and a workspace with no contact directory has none.
    test("refuses seeded targeting in a workspace with no contact directory", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;

      try {
        await expect(
          createSurvey(
            mockWorkspaceId,
            { ...mockCreateSurveyInput, type: "app" },
            {
              creationFacts: WORKSPACE_CREATION_FACTS,
              targetingActor: OWNER_TARGETING_ACTOR,
              privateSegmentFilters: filters,
            }
          )
        ).rejects.toThrow(new InvalidInputError(CONTACT_DIRECTORY_MISSING_MESSAGE));
        expect(prisma.survey.create).not.toHaveBeenCalled();
      } finally {
        vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(mockDirectoryId);
      }
    });

    test("refuses seeded targeting that names a survey hidden from the creator", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({
        id: "clrestricted00000000000001",
      });
      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "surveyInteraction" },
            qualifier: { operator: "haveCompleted" },
            value: {
              surveyScope: "specific",
              surveyIds: ["clrestricted00000000000001"],
              within: { amount: 30, unit: "days" },
            },
          },
        },
      ] as unknown as TBaseFilters;

      await expect(
        createSurvey(
          mockWorkspaceId,
          { ...mockCreateSurveyInput, type: "app" },
          {
            creationFacts: WORKSPACE_CREATION_FACTS,
            targetingActor: MEMBER_TARGETING_ACTOR,
            privateSegmentFilters: filters,
          }
        )
      ).rejects.toThrow(InvalidInputError);
      expect(prisma.survey.create).not.toHaveBeenCalled();
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("refuses to seed the private segment with a key deleted since (ENG-7746)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput, type: "app" });
      vi.mocked(holdSegmentFilterAttributeKeys).mockRejectedValueOnce(
        new InvalidInputError("Contact attribute key 'plan' was not found in this contact directory")
      );
      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;

      await expect(
        createSurvey(
          mockWorkspaceId,
          { ...mockCreateSurveyInput, type: "app" },
          {
            creationFacts: WORKSPACE_CREATION_FACTS,
            targetingActor: OWNER_TARGETING_ACTOR,
            privateSegmentFilters: filters,
          }
        )
      ).rejects.toThrow(InvalidInputError);
      expect(prisma.segment.create).not.toHaveBeenCalled();
    });

    test("seeds the private segment with the provided filters for app surveys", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        type: "app",
      });
      vi.mocked(prisma.segment.create, { partial: true }).mockResolvedValueOnce({
        id: "segment-123",
        workspaceId: mockWorkspaceId,
        title: mockSurveyOutput.id,
        isPrivate: true,
        filters: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const filters = [
        {
          id: "clf01234567890123456789012",
          connector: null,
          resource: {
            id: "clf11234567890123456789012",
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
        },
      ] as unknown as TBaseFilters;

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, type: "app" },
        {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
          privateSegmentFilters: filters,
        }
      );

      expect(prisma.segment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ filters, isPrivate: true }),
        })
      );
    });

    test("creates survey with follow-ups", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      const followUp = {
        id: "followup1",
        name: "Follow up 1",
        trigger: { type: "response", properties: null },
        action: {
          type: "send-email",
          properties: {
            to: "abc@example.com",
            attachResponseData: true,
            body: "Hello",
            from: "hello@exmaple.com",
            replyTo: ["hello@example.com"],
            subject: "Follow up",
          },
        },
        surveyId: mockSurveyOutput.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TSurveyFollowUp;

      const surveyWithFollowUps = {
        ...mockCreateSurveyInput,
        followUps: [followUp],
      };

      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(mockWorkspaceId, surveyWithFollowUps, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });

      expect(prisma.survey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            followUps: {
              create: [
                expect.objectContaining({
                  name: "Follow up 1",
                }),
              ],
            },
          }),
        })
      );
    });

    test("creates survey languages from validated language inputs", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { id: "cllang12345678901234567890", workspaceId: mockWorkspaceId },
      ]);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          languages: [
            {
              default: true,
              enabled: true,
              language: {
                id: "cllang12345678901234567890",
                code: "en-US",
                alias: null,
                workspaceId: mockWorkspaceId,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            },
          ],
        },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.survey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            languages: {
              create: [
                {
                  language: {
                    connect: {
                      id: "cllang12345678901234567890",
                    },
                  },
                  default: true,
                  enabled: true,
                },
              ],
            },
          }),
        })
      );
    });

    test("preserves an explicitly provided segment relation for existing callers", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.segment.findUnique.mockResolvedValueOnce({
        id: "clseg123456789012345678901",
        title: "Segment",
        description: null,
        isPrivate: false,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: mockDirectoryId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          segment: {
            id: "clseg123456789012345678901",
            title: "Segment",
            description: null,
            isPrivate: false,
            filters: [],
            workspaceId: mockWorkspaceId,
            surveys: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.survey.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            segment: {
              connect: {
                id: "clseg123456789012345678901",
                isPrivate: false,
                directoryId: mockDirectoryId,
              },
            },
          }),
        })
      );
    });

    test("refuses a new survey's own targeting that nests another survey's private segment (ENG-7269)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      const privateSegmentId = "clprivatesegment000000001";
      prisma.segment.findMany.mockResolvedValue([
        { id: privateSegmentId, isPrivate: true, filters: [] },
      ] as never);

      await expect(
        createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
          privateSegmentFilters: [
            {
              id: "clfilter00000000000000001",
              connector: null,
              resource: {
                id: "clresource000000000000001",
                root: { type: "segment", segmentId: privateSegmentId },
                qualifier: { operator: "userIsIn" },
                value: privateSegmentId,
              },
            },
          ] as never,
        })
      ).rejects.toThrow("A segment filter can't use a survey's own targeting segment");
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("refuses linking a new survey to another survey's private segment (ENG-7269)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.segment.findUnique.mockResolvedValueOnce({
        workspaceId: mockWorkspaceId,
        directoryId: mockDirectoryId,
        isPrivate: true,
      } as never);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            segment: {
              id: "clseg123456789012345678901",
              title: "clsurveyother0000000000001",
              description: null,
              isPrivate: true,
              filters: [],
              workspaceId: mockWorkspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(new InvalidInputError("A survey can only be linked to a shared segment"));
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("rejects an explicitly provided segment from another workspace", async () => {
      prisma.segment.findUnique.mockResolvedValueOnce({
        id: "clseg123456789012345678901",
        title: "Segment",
        description: null,
        isPrivate: false,
        filters: [],
        workspaceId: "clotherworkspace1234567890",
        directoryId: "clotherdirectory12345678",
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            segment: {
              id: "clseg123456789012345678901",
              title: "Segment",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: mockWorkspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("rejects an explicitly provided segment that does not exist", async () => {
      prisma.segment.findUnique.mockResolvedValueOnce(null);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            segment: {
              id: "clseg123456789012345678901",
              title: "Segment",
              description: null,
              isPrivate: false,
              filters: [],
              workspaceId: mockWorkspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(ResourceNotFoundError);

      expect(prisma.survey.create).not.toHaveBeenCalled();
    });
  });
});
