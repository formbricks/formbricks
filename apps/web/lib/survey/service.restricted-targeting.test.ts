import { MEMBER_TARGETING_ACTOR, mockDirectoryId } from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError, ValidationError } from "@formbricks/types/errors";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { updateSurveyInternal } from "./service";

describe("app survey targeting on save only reads surveys the saver can see (ENG-6870)", () => {
  const restrictedId = "clrestricted00000000000001";
  const segmentId = "clownsegment000000000001";
  const interaction = (surveyIds: string[]) => [
    {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
      },
    },
  ];
  const save = (
    filters: unknown,
    options: Parameters<typeof updateSurveyInternal>[2],
    surveys: string[] = []
  ) =>
    updateSurveyInternal(
      {
        ...updateSurveyInput,
        status: "draft",
        type: "app",
        segment: {
          id: segmentId,
          title: "seg",
          description: null,
          isPrivate: true,
          filters,
          workspaceId: updateSurveyInput.workspaceId,
          surveys,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      } as Parameters<typeof updateSurveyInternal>[0],
      true,
      options
    );
  /**
   * The survey, on its own private segment (`ownSegment`) or none, then the saved segment's row: its
   * workspace (tenancy guard), and, when it is another segment the save links to, its stored filters.
   */
  const storeSegment = (storedFilters: unknown, { ownSegment = true, connected = [] as string[] } = {}) => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
      ...mockSurveyOutput,
      status: "draft",
      segment: ownSegment
        ? {
            id: segmentId,
            title: "seg",
            description: null,
            isPrivate: true,
            filters: storedFilters,
            workspaceId: updateSurveyInput.workspaceId,
            surveys: connected.map((id) => ({ id })),
            createdAt: new Date(),
            updatedAt: new Date(),
          }
        : null,
    });
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({ directoryId: mockDirectoryId });
    if (!ownSegment) {
      mockedPrisma(prisma).segment.findFirst.mockResolvedValueOnce({
        isPrivate: false,
        filters: storedFilters,
      });
    }
    mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
    // ENG-7539: which stored filter surveys the saver sees, read to put back the ones they don't; none here.
    vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  });

  test("refuses a member adding a restricted survey to the targeting", async () => {
    storeSegment([]);
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });

    await expect(
      save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR })
    ).rejects.toThrow(InvalidInputError);
    expect(prisma.survey.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [restrictedId] } }) })
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("keeps a restricted survey an administrator already targeted when a member saves", async () => {
    storeSegment(interaction([restrictedId]));

    await save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: segmentId }) })
    );
  });

  // Pointing the survey at another segment targets it with that segment's whole stored tree.
  test("checks the whole stored tree when the save points the survey at another segment", async () => {
    storeSegment(interaction([restrictedId]), { ownSegment: false });
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });

    // The filters sent are not what the survey would be targeted with, so they decide nothing.
    await expect(
      save([], { targetingActor: MEMBER_TARGETING_ACTOR }, [updateSurveyInput.id])
    ).rejects.toThrow(InvalidInputError);
    expect(prisma.survey.update).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  // ENG-6957: other surveys listed on the segment are not connected, so they add nothing to check.
  test("checks only what the filters add when the save lists other surveys on the segment", async () => {
    storeSegment(interaction([restrictedId]));

    await save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR }, [
      "clothersurvey000000000001",
    ]);

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: segmentId }),
        data: { filters: interaction([restrictedId]) },
      })
    );
  });

  // ENG-6955: a stored hidden id only rides along in a filter that keeps its operator, scope and window.
  test.each([
    ["operator", { qualifier: { operator: "haveNotCompleted" } }],
    ["within", { value: { surveyScope: "specific", within: { amount: 7, unit: "days" } } }],
  ])("refuses a member who changes the %s of a filter holding a restricted survey", async (_, change) => {
    storeSegment(interaction([restrictedId]));
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });
    const [base] = interaction([restrictedId]);
    const edited = [
      {
        ...base,
        resource: {
          ...base.resource,
          ...change,
          value: {
            ...base.resource.value,
            surveyIds: [restrictedId],
            ...(change as { value?: object }).value,
          },
        },
      },
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(InvalidInputError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("refuses a member who changes a filter while a sibling filter still reads the same restricted survey", async () => {
    const [base] = interaction([restrictedId]);
    const sibling = { ...base, id: "clf21234567890123456789012" };
    storeSegment([base, sibling]);
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });
    const edited = [
      { ...base, resource: { ...base.resource, qualifier: { operator: "haveNotCompleted" } } },
      sibling,
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(InvalidInputError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("refuses a member who drops the only other survey from a filter holding a restricted one", async () => {
    const visibleId = "clvisible000000000000000001";
    const stored = interaction([visibleId, restrictedId]);
    storeSegment(stored);
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: visibleId }]);
    vi.mocked(prisma.survey.findFirst, { partial: true }).mockResolvedValueOnce({ id: restrictedId });

    await expect(
      save(interaction([restrictedId]), { targetingActor: MEMBER_TARGETING_ACTOR })
    ).rejects.toThrow(InvalidInputError);
  });

  // ENG-7539: the editor only held the tree without the surveys the saver can't see.
  test("puts the hidden surveys back into a locked rule the member saved unchanged", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([]);
    const redacted = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await save(redacted, { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { filters: interaction([restrictedId]) } })
    );
  });

  // CodeRabbit 4928619069: a full save is held to `ZSurvey`, which a locked rule holding no visible survey
  // fails until its hidden surveys are back. Goes through the real validation, not a draft save.
  test.each([
    ["a legacy write", {}],
    ["a write with its Embedded Data", { embeddedFields: [] }],
  ])(
    "a full save (%s) takes back a locked rule holding no survey the member sees, then holds it to ZSurvey",
    async (_label, extra) => {
      storeSegment(interaction([restrictedId]));
      // The stored survey is live, like the save.
      prisma.survey.findUnique.mockReset();
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
        ...mockSurveyOutput,
        status: "inProgress",
        segment: {
          id: segmentId,
          title: "seg",
          description: null,
          isPrivate: true,
          filters: interaction([restrictedId]),
          workspaceId: updateSurveyInput.workspaceId,
          surveys: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const [base] = interaction([]);
      const redacted = [
        { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
      ];
      const fullSave = (filters: unknown) =>
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            ...extra,
            status: "inProgress",
            type: "app",
            segment: {
              id: segmentId,
              title: "seg",
              description: null,
              isPrivate: true,
              filters,
              workspaceId: updateSurveyInput.workspaceId,
              surveys: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          } as Parameters<typeof updateSurveyInternal>[0],
          false,
          { targetingActor: MEMBER_TARGETING_ACTOR }
        );

      await fullSave(redacted);

      expect(prisma.segment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { filters: interaction([restrictedId]) } })
      );
    }
  );

  // A shared segment is only linked by a survey save, never written from it, so its redacted locked rule
  // (no survey the member sees) must not fail the stored-form check.
  test("a full save keeps a shared segment whose locked rule holds no survey the member sees", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([]);
    const redacted = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];
    const sharedSegment = {
      id: segmentId,
      title: "Shared segment",
      description: null,
      isPrivate: false,
      workspaceId: updateSurveyInput.workspaceId,
      surveys: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    prisma.survey.findUnique.mockReset();
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({
      ...mockSurveyOutput,
      status: "inProgress",
      segment: { ...sharedSegment, filters: interaction([restrictedId]) },
    });

    await expect(
      updateSurveyInternal(
        {
          ...updateSurveyInput,
          embeddedFields: [],
          status: "inProgress",
          type: "app",
          segment: { ...sharedSegment, filters: redacted },
        } as Parameters<typeof updateSurveyInternal>[0],
        false,
        { targetingActor: MEMBER_TARGETING_ACTOR }
      )
    ).resolves.toBeDefined();
    expect(prisma.segment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ filters: expect.anything() }) })
    );
  });

  test("a full save refuses a rule that holds no survey and isn't a stored locked rule", async () => {
    storeSegment([]);
    const [base] = interaction([]);
    const forged = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await expect(
      updateSurveyInternal(
        {
          ...updateSurveyInput,
          status: "inProgress",
          type: "app",
          segment: {
            id: segmentId,
            title: "seg",
            description: null,
            isPrivate: true,
            filters: forged,
            workspaceId: updateSurveyInput.workspaceId,
            surveys: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        } as Parameters<typeof updateSurveyInternal>[0],
        false,
        { targetingActor: MEMBER_TARGETING_ACTOR }
      )
    ).rejects.toThrow(ValidationError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("restores a locked mixed rule saved unchanged, without counting its hidden survey as added", async () => {
    const visibleId = "clvisible000000000000000001";
    storeSegment(interaction([visibleId, restrictedId]));
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: visibleId }]);
    const [base] = interaction([visibleId]);
    const redacted = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await save(redacted, { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.survey.findFirst).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { filters: interaction([visibleId, restrictedId]) } })
    );
  });

  test("refuses a member who changes the visible surveys of a locked mixed rule", async () => {
    const visibleId = "clvisible000000000000000001";
    const otherVisibleId = "clvisible000000000000000002";
    storeSegment(interaction([visibleId, restrictedId]));
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: visibleId }, { id: otherVisibleId }]);
    const [base] = interaction([otherVisibleId]);
    const edited = [
      { ...base, resource: { ...base.resource, value: { ...base.resource.value, hiddenSurveyCount: 1 } } },
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(
      `The rule ${base.id} uses surveys you can't see`
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("refuses a member who changes the operator of a locked rule, naming the rule", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([]);
    const edited = [
      {
        ...base,
        resource: {
          ...base.resource,
          qualifier: { operator: "haveNotCompleted" },
          value: { ...base.resource.value, hiddenSurveyCount: 1 },
        },
      },
    ];

    await expect(save(edited, { targetingActor: MEMBER_TARGETING_ACTOR })).rejects.toThrow(
      `The rule ${base.id} uses surveys you can't see`
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("lets a member remove a locked rule", async () => {
    storeSegment(interaction([restrictedId]));

    await save([], { targetingActor: MEMBER_TARGETING_ACTOR });

    expect(prisma.segment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { filters: [] } })
    );
  });

  test("lets an organization owner change a filter holding a restricted survey", async () => {
    storeSegment(interaction([restrictedId]));
    const [base] = interaction([restrictedId]);
    const edited = [{ ...base, resource: { ...base.resource, qualifier: { operator: "haveNotCompleted" } } }];

    await save(edited, {
      targetingActor: { enforced: true, isOrganizationAdmin: true, kind: "user", userId: "u0" },
    });

    expect(prisma.segment.updateMany).toHaveBeenCalled();
  });

  test("fails closed when a save adds a survey with no actor to check it against", async () => {
    storeSegment([]);

    await expect(save(interaction([restrictedId]), {})).rejects.toThrow(/acting user or API key/);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("needs no actor when the save leaves the targeting's surveys alone", async () => {
    storeSegment(interaction([restrictedId]));

    await save(interaction([restrictedId]), {});

    expect(prisma.segment.updateMany).toHaveBeenCalled();
  });
});
