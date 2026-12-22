import "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ActionClass } from "@formbricks/database/prisma";
import { TActionClass } from "@formbricks/types/action-classes";
import { toDesiredEmbeddedFields } from "@formbricks/types/embedded-data-mapping";
import { InvalidInputError, ValidationError } from "@formbricks/types/errors";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { handleTriggerUpdates } from "@/modules/survey/lib/trigger-updates";
import { testInputValidation } from "@/vitestSetup";
import {
  mockActionClass,
  mockId,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { getSurveyCount, updateSurvey, updateSurveyInternal } from "./service";

describe("Tests for updateSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  // ENG-6935: a legacy write is validated against the rows it leaves the survey with, once they are
  // read. Without that check it is not validated at all.
  test("a legacy write whose logic sets a variable the survey doesn't have is refused, and not written", async () => {
    prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
    const [firstBlock, ...otherBlocks] = updateSurveyInput.blocks;
    // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
    const dangling = {
      ...updateSurveyInput,
      blocks: [
        {
          ...firstBlock,
          logic: [
            {
              id: "cldanglingrule000000000001",
              conditions: { id: "cldanglinggroup00000000001", connector: "and", conditions: [] },
              actions: [
                {
                  id: "cldanglingaction0000000001",
                  objective: "calculate",
                  variableId: "clnosuchvariable0000000001",
                  operator: "assign",
                  value: { type: "static", value: 1 },
                },
              ],
            },
          ],
        },
        ...otherBlocks,
      ],
    } as TSurvey;
    expect(dangling.embeddedFields).toBeUndefined();

    await expect(updateSurvey(dangling)).rejects.toThrow(ValidationError);
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  // ENG-2586: a CTA URL the stored survey already holds stays savable, though today's format check refuses
  // it; a new or changed one, and publishing a draft that holds one, are still refused.
  describe("a CTA URL the stored survey already holds", () => {
    const ctaBlock = (buttonUrl: string) => ({
      id: "clctablock0000000000000001",
      name: "CTA",
      elements: [
        {
          id: "cta_link",
          type: "cta",
          headline: { default: "Find out more" },
          required: false,
          buttonExternal: true,
          buttonUrl,
          ctaButtonLabel: { default: "Open" },
        },
      ],
    });
    const withCta = <T extends { blocks: unknown[] }>(survey: T, buttonUrl: string, status?: string): T => ({
      ...survey,
      ...(status ? { status } : {}),
      blocks: [...survey.blocks, ctaBlock(buttonUrl)],
    });

    test("keeps an unchanged stored URL on an unrelated save", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(withCta(mockSurveyOutput, "mailto:support") as never);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey({ ...withCta(updateSurveyInput, "mailto:support"), name: "Renamed" });

      expect(prisma.survey.update).toHaveBeenCalled();
    });

    test("refuses a changed URL", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(withCta(mockSurveyOutput, "mailto:support") as never);

      await expect(updateSurvey(withCta(updateSurveyInput, "mailto:help"))).rejects.toThrow(
        expect.objectContaining({ name: "ValidationError", message: expect.stringContaining("buttonUrl") })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses publishing a draft that holds one", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(
        withCta(mockSurveyOutput, "mailto:support", "draft") as never
      );

      await expect(updateSurvey(withCta(updateSurveyInput, "mailto:support"))).rejects.toThrow(
        expect.objectContaining({ name: "ValidationError", message: expect.stringContaining("buttonUrl") })
      );
      expect(prisma.survey.update).not.toHaveBeenCalled();
    });
  });

  describe("reserved names for newly declared fields", () => {
    test("rejects a save that ADDS a hidden field named after a reserved field, and does not write", async () => {
      vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        hiddenFields: { enabled: true, fieldIds: [] },
      });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, hiddenFields: { enabled: true, fieldIds: ["country"] } },
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    /**
     * A stored survey's rows, as they would exist beside its columns. ENG-3228 made the naming guard
     * read `existing.embeddedFields`, so a fixture whose rows and columns disagree grandfathers
     * nothing — and every stored survey's rows are reconciled from its columns on every write.
     */
    const withRowsForColumns = <T extends { variables?: unknown; hiddenFields?: unknown }>(survey: T) => ({
      ...survey,
      embeddedDataLinks: toDesiredEmbeddedFields({
        variables: survey.variables as never,
        hiddenFields: survey.hiddenFields as never,
      }).map(({ storageKey, ...field }) => ({ storageKey, embeddedData: field })),
    });

    test("GRANDFATHER: a save on a survey that ALREADY has `country` succeeds and keeps the field", async () => {
      // Draft on both sides: `skipValidation` is restricted to draft-to-draft writes by the
      // ENG-1939/ENG-2115 gate, which runs after this guard. The grandfathering under test is
      // unaffected by the status.
      const grandfathered = {
        ...mockSurveyOutput,
        status: "draft",
        hiddenFields: { enabled: true, fieldIds: ["country"] },
      };
      prisma.survey.findUnique.mockResolvedValueOnce(
        withRowsForColumns(grandfathered) as Awaited<ReturnType<typeof prisma.survey.findUnique>>
      );
      prisma.survey.update.mockResolvedValueOnce(
        grandfathered as Awaited<ReturnType<typeof prisma.survey.update>>
      );

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", hiddenFields: { enabled: true, fieldIds: ["country"] } },
          true
        )
      ).resolves.toBeDefined();

      // Nothing is renamed or dropped: the field is written back exactly as it was, as a row.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "country" }) })
      );
    });

    test("GRANDFATHER: a grandfathered survey may still not ADD a second reserved name", async () => {
      vi.mocked(prisma.survey.findUnique, { partial: true, deep: true }).mockResolvedValueOnce({
        ...mockSurveyOutput,
        hiddenFields: { enabled: true, fieldIds: ["country"] },
      });

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, hiddenFields: { enabled: true, fieldIds: ["country", "browser"] } },
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("GRANDFATHER: a survey that already declares `country` as a VARIABLE keeps it", async () => {
      const variable = { id: "wcfy2mkgc1ky2rzq7pcpjrxk", name: "country", type: "text" as const, value: "" };
      const grandfathered = { ...mockSurveyOutput, status: "draft", variables: [variable] };
      prisma.survey.findUnique.mockResolvedValueOnce(
        withRowsForColumns(grandfathered) as Awaited<ReturnType<typeof prisma.survey.findUnique>>
      );
      prisma.survey.update.mockResolvedValueOnce(
        grandfathered as Awaited<ReturnType<typeof prisma.survey.update>>
      );

      await expect(
        updateSurveyInternal({ ...updateSurveyInput, status: "draft", variables: [variable] }, true)
      ).resolves.toBeDefined();
    });

    test("accepts adding an ordinary new hidden field name", async () => {
      const draft = { ...mockSurveyOutput, status: "draft" };
      prisma.survey.findUnique.mockResolvedValueOnce(
        draft as Awaited<ReturnType<typeof prisma.survey.findUnique>>
      );
      prisma.survey.update.mockResolvedValueOnce(draft as Awaited<ReturnType<typeof prisma.survey.update>>);

      await expect(
        updateSurveyInternal(
          { ...updateSurveyInput, status: "draft", hiddenFields: { enabled: true, fieldIds: ["team_size"] } },
          true
        )
      ).resolves.toBeDefined();

      expect(prisma.survey.update).toHaveBeenCalled();
    });
  });
});

describe("Tests for getSurveyCount service", () => {
  describe("Happy Path", () => {
    test("Counts the total number of surveys for a given workspace ID", async () => {
      const count = await getSurveyCount(mockId);
      expect(count).toEqual(1);
    });

    test("Returns zero count when there are no surveys for a given workspace ID", async () => {
      prisma.survey.count.mockResolvedValue(0);
      const count = await getSurveyCount(mockId);
      expect(count).toEqual(0);
    });

    test("Counts archived surveys too so the onboarding gate stays satisfied", async () => {
      await getSurveyCount(mockId);
      // The onboarding count must be archive-inclusive: no archivedAt filter in the where clause.
      expect(prisma.survey.count).toHaveBeenCalledWith({
        where: { workspaceId: mockId },
      });
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurveyCount, "123#");

    test("Throws a generic Error for other unexpected issues", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.survey.count.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getSurveyCount(mockId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for handleTriggerUpdates", () => {
  const mockWorkspaceId = "env-123";
  const mockActionClassId1 = "action-123";
  const mockActionClassId2 = "action-456";

  const mockActionClasses: ActionClass[] = [
    {
      id: mockActionClassId1,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: mockWorkspaceId,
      name: "Test Action 1",
      description: "Test action description 1",
      type: "code",
      key: "test-action-1",
      noCodeConfig: null,
    },
    {
      id: mockActionClassId2,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: mockWorkspaceId,
      name: "Test Action 2",
      description: "Test action description 2",
      type: "code",
      key: "test-action-2",
      noCodeConfig: null,
    },
  ];

  test("adds new triggers correctly", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];
    const currentTriggers: TSurvey["triggers"] = [];

    const result = handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses);

    expect(result).toHaveProperty("create");
    expect(result.create).toEqual([{ actionClassId: mockActionClassId1 }]);
  });

  test("removes deleted triggers correctly", () => {
    const updatedTriggers: TSurvey["triggers"] = [];
    const currentTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];

    const result = handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses);

    expect(result).toHaveProperty("deleteMany");
    expect(result.deleteMany).toEqual({ actionClassId: { in: [mockActionClassId1] } });
  });

  test("handles both adding and removing triggers", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: mockActionClassId2,
          name: "Test Action 2",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-2",
        },
      },
    ] as TSurvey["triggers"];

    const currentTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];

    const result = handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses);

    expect(result).toHaveProperty("create");
    expect(result).toHaveProperty("deleteMany");
    expect(result.create).toEqual([{ actionClassId: mockActionClassId2 }]);
    expect(result.deleteMany).toEqual({ actionClassId: { in: [mockActionClassId1] } });
  });

  test("returns empty object when no triggers provided", () => {
    const result = handleTriggerUpdates(undefined, [], mockActionClasses);
    expect(result).toEqual({});
  });

  test("throws InvalidInputError for invalid trigger IDs", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: "invalid-action-id",
          name: "Invalid Action",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "invalid-action",
        },
      },
    ] as TSurvey["triggers"];

    const currentTriggers: TSurvey["triggers"] = [];

    expect(() => handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses)).toThrow(
      InvalidInputError
    );
  });

  test("throws InvalidInputError for duplicate trigger IDs", () => {
    const updatedTriggers = [
      {
        actionClass: {
          id: mockActionClassId1,
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
      {
        actionClass: {
          id: mockActionClassId1, // Duplicated ID
          name: "Test Action 1",
          workspaceId: mockWorkspaceId,
          type: "code",
          key: "test-action-1",
        },
      },
    ] as TSurvey["triggers"];
    const currentTriggers: TSurvey["triggers"] = [];

    expect(() => handleTriggerUpdates(updatedTriggers, currentTriggers, mockActionClasses)).toThrow(
      InvalidInputError
    );
  });
});
