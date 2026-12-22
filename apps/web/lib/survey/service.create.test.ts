import {
  OWNER_TARGETING_ACTOR,
  WORKSPACE_CREATION_FACTS,
  mockActionClasses,
  mockCreateSurveyInput,
  mockUserId,
  mockWorkspaceId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError } from "@formbricks/types/errors";
import { getActionClasses } from "@/lib/actionClass/service";
import { getMembershipByUserIdOrganizationId } from "@/lib/membership/service";
import {
  getOrganizationByWorkspaceId,
  subscribeOrganizationMembersToSurveyResponses,
} from "@/lib/organization/service";
import { mockOrganizationOutput, mockSurveyOutput, updateSurveyInput } from "./__mock__/survey.mock";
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
    test("creates a survey successfully", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      const result = await createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });

      expect(prisma.survey.create).toHaveBeenCalled();
      expect(result.name).toEqual(mockSurveyOutput.name);
      expect(subscribeOrganizationMembersToSurveyResponses).toHaveBeenCalled();
    });

    test("refuses a createdBy who is not a member of the survey's organization (ENG-7371)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(getMembershipByUserIdOrganizationId).mockResolvedValueOnce(null);

      await expect(
        createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
          creationFacts: WORKSPACE_CREATION_FACTS,
          targetingActor: OWNER_TARGETING_ACTOR,
        })
      ).rejects.toThrow(InvalidInputError);

      expect(getMembershipByUserIdOrganizationId).toHaveBeenCalledWith(
        mockUserId,
        mockOrganizationOutput.id,
        undefined
      );
      expect(prisma.survey.create).not.toHaveBeenCalled();
      expect(subscribeOrganizationMembersToSurveyResponses).not.toHaveBeenCalled();
    });

    test("does not look up a membership when the survey has no createdBy", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, createdBy: undefined },
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(getMembershipByUserIdOrganizationId).not.toHaveBeenCalled();
      expect(prisma.survey.create).toHaveBeenCalled();
    });

    test("fills the codes a created survey lacks (ENG-6782)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });

      await createSurvey(
        mockWorkspaceId,
        // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
        {
          ...mockCreateSurveyInput,
          questions: undefined,
          blocks: updateSurveyInput.blocks,
        } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const { data } = prisma.survey.create.mock.calls[0][0] as {
        data: { blocks: { elements: { type: string; code?: string }[] }[] };
      };
      const coded = data.blocks
        .flatMap((block) => block.elements)
        .filter((element) => element.type !== "cta");
      expect(coded.length).toBeGreaterThan(0);
      expect(coded.map((element) => element.code)).toEqual(coded.map((_, index) => `q${index + 1}`));
    });

    test("stores no earlier texts a client sent, as the new survey has no answers yet (ADR 0069)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });
      const blocks = [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "fruit",
              type: "multipleChoiceSingle",
              headline: { default: "Fruit?" },
              required: true,
              choices: [
                { id: "c1", label: { default: "Apple" }, earlierLabels: { default: ["Pear"] } },
                { id: "c2", label: { default: "Banana" } },
              ],
            },
          ],
        },
      ];

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, questions: undefined, blocks } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const { data } = prisma.survey.create.mock.calls[0][0] as {
        data: { blocks: { elements: { choices: Record<string, unknown>[] }[] }[] };
      };
      expect(data.blocks[0].elements[0].choices[0]).not.toHaveProperty("earlierLabels");
    });

    test("writes the visibility and owner it was handed, not anything from the body (ENG-3282)", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });

      await createSurvey(
        mockWorkspaceId,
        { ...mockCreateSurveyInput, visibility: "workspace", ownerId: "body-owner" } as never,
        {
          creationFacts: { ownerId: "user-1", visibility: "restricted" },
          targetingActor: OWNER_TARGETING_ACTOR,
        }
      );

      const { data } = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(data).toMatchObject({ owner: { connect: { id: "user-1" } }, visibility: "restricted" });
      expect(data).not.toHaveProperty("ownerId");

      prisma.survey.create.mockClear();
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput });
      await createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });
      const { data: ownerless } = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(ownerless).toMatchObject({ visibility: "workspace" });
      expect(ownerless).not.toHaveProperty("owner");
    });

    test("returns the survey as it stands AFTER its Embedded Data rows are written", async () => {
      // ENG-2412: `createSurvey` used to return the row it selected before the reconcile, whose
      // `embeddedDataLinks` is necessarily empty — the links do not exist yet. That was survivable
      // only while `getSurveyEmbeddedFields` fell back to the legacy columns; without the fallback it
      // reports a survey that just persisted fields as having none. The read has to happen after.
      //
      // `findUniqueOrThrow` is given links here while `create` is not, so this fails if the return
      // ever goes back to the pre-reconcile object.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      } as never);
      prisma.survey.findUniqueOrThrow.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [
          {
            storageKey: "utm_source",
            embeddedData: {
              name: "utm_source",
              source: "ingested",
              dataType: "string",
              defaultValue: null,
              locked: false,
            },
          },
        ],
      } as never);

      const result = await createSurvey(mockWorkspaceId, mockCreateSurveyInput, {
        creationFacts: WORKSPACE_CREATION_FACTS,
        targetingActor: OWNER_TARGETING_ACTOR,
      });

      expect(result.embeddedFields).toEqual([
        {
          field: {
            name: "utm_source",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "utm_source" },
        },
      ]);
    });

    test("writes an embeddedFields create payload as rows, never as columns or a nested write", async () => {
      // Both create schemas dropped their `embeddedFields` omission, so `POST /api/v1/management/surveys`
      // reaches this branch. Nothing else passed `embeddedFields` to `createSurvey`, so deleting the
      // derive — or reverting the parsed body to the unvalidated one — used to keep the suite green.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput, embeddedDataLinks: [] } as never);
      prisma.survey.findUniqueOrThrow.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      } as never);

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          embeddedFields: [
            {
              field: {
                key: null,
                name: "plan",
                source: "ingested",
                dataType: "string",
                defaultValue: null,
                locked: false,
              },
              link: { storageKey: "plan" },
            },
            {
              field: {
                key: null,
                name: "score",
                source: "computed",
                dataType: "number",
                defaultValue: "0",
                locked: false,
              },
              link: { storageKey: "clx000000000000000000001" },
            },
          ],
        } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const createArg = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };

      // ENG-2404: the rows are the only place the fields land — `Survey` has no column for either
      // legacy key, so Prisma would refuse both.
      expect(createArg.data).not.toHaveProperty("hiddenFields");
      expect(createArg.data).not.toHaveProperty("variables");
      expect(
        vi.mocked(prisma.surveyEmbeddedData.create).mock.calls.map(([args]) => args.data.storageKey)
      ).toEqual(["plan", "clx000000000000000000001"]);
      // And never as a nested relation write: `Survey` owns `embeddedDataLinks`, so leaving the key
      // on the payload would turn it into one.
      expect(createArg.data).not.toHaveProperty("embeddedFields");
    });

    test("a shared field is checked against the library row on create, not the payload", async () => {
      // The create path refuses an unstorable legacy projection before the transaction, so it has to
      // resolve the link itself — `reconcileEmbeddedData` re-checks it inside, but by then a refusal
      // would be a rolled-back create rather than a 400.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      // Answers both calls: this path resolves the link before the transaction, and `reconcileEmbeddedData`
      // re-checks it inside.
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
        {
          id: "clx000000000000000000009",
          key: "plan_tier",
          source: "computed",
          name: "Plan tier",
          dataType: "number",
          defaultValue: 7,
          locked: true,
        },
      ] as never);
      prisma.survey.create.mockResolvedValueOnce({ ...mockSurveyOutput, embeddedDataLinks: [] } as never);
      prisma.survey.findUniqueOrThrow.mockResolvedValueOnce({
        ...mockSurveyOutput,
        embeddedDataLinks: [],
      } as never);

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          embeddedFields: [
            {
              field: {
                id: "clx000000000000000000009",
                // Every one of these disagrees with the row above, and none of it survives.
                key: "not_the_rows_key",
                name: "Not the row's name",
                source: "computed",
                dataType: "string",
                defaultValue: "made up",
                locked: false,
              },
              link: { storageKey: "clx000000000000000000001" },
            },
          ],
        } as never,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      const createArg = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(createArg.data).not.toHaveProperty("variables");

      // The link goes to the library row the payload named, and nothing about its definition is
      // written back from the payload's made-up claims about it.
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            embeddedDataId: "clx000000000000000000009",
            storageKey: "clx000000000000000000001",
          }),
        })
      );
      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
      expect(prisma.embeddedData.updateMany).not.toHaveBeenCalled();
    });

    test("a shared field's name clash is caught through its library key, not the payload's", async () => {
      // The payload's key disagrees with the row's, so only a check that reads the library row sees
      // the shared field answer to `plan_tier` — the name the local variable already has.
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
        {
          id: "clx000000000000000000009",
          key: "plan_tier",
          source: "computed",
          name: "Plan tier",
          dataType: "number",
          defaultValue: 7,
          locked: false,
        },
      ] as never);

      await expect(
        createSurvey(
          mockWorkspaceId,
          {
            ...mockCreateSurveyInput,
            embeddedFields: [
              {
                field: {
                  key: null,
                  name: "plan_tier",
                  source: "computed",
                  dataType: "number",
                  defaultValue: 0,
                  locked: false,
                },
                link: { storageKey: "clx000000000000000000002" },
              },
              {
                field: {
                  id: "clx000000000000000000009",
                  key: "other_key",
                  name: "Plan tier",
                  source: "computed",
                  dataType: "number",
                  defaultValue: 7,
                  locked: false,
                },
                link: { storageKey: "clx000000000000000000001" },
              },
            ],
          } as never,
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(/unique/);
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });

    test("strips archivedAt from a create payload so a caller can't create a pre-archived survey", async () => {
      vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
      prisma.survey.create.mockResolvedValueOnce({
        ...mockSurveyOutput,
      });

      await createSurvey(
        mockWorkspaceId,
        {
          ...mockCreateSurveyInput,
          // archivedAt is not part of the create schema; a supplied value must never reach the DB,
          // otherwise the purge cron would hard-delete the survey with no archive audit or retention window.
          archivedAt: new Date("2020-01-01T00:00:00Z"),
        } as typeof mockCreateSurveyInput,
        { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
      );

      expect(prisma.survey.create).toHaveBeenCalledTimes(1);
      const createArg = prisma.survey.create.mock.calls[0][0] as { data: Record<string, unknown> };
      expect(createArg.data).not.toHaveProperty("archivedAt");
    });

    test("throws InvalidInputError when creating a non-draft app survey with no triggers", async () => {
      await expect(
        createSurvey(
          mockWorkspaceId,
          { ...mockCreateSurveyInput, type: "app", status: "inProgress" },
          { creationFacts: WORKSPACE_CREATION_FACTS, targetingActor: OWNER_TARGETING_ACTOR }
        )
      ).rejects.toThrow(InvalidInputError);
      expect(prisma.survey.create).not.toHaveBeenCalled();
    });
  });
});
