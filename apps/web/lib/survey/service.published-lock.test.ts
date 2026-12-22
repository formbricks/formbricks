import { OWN_PRIVATE_SEGMENT, draftSurveyWithOwnPrivateSegment } from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Survey } from "@formbricks/database/prisma";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError } from "@formbricks/types/errors";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { getActionClasses } from "@/lib/actionClass/service";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { updateSurvey, updateSurveyInternal } from "./service";

describe("Tests for updateSurvey", () => {
  beforeEach(() => {
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  describe("Sad Path", () => {
    // ENG-6783: the published lock holds on the editor save and v1 PUT, which both land here.
    describe("published lock (ENG-6783)", () => {
      const choiceElement = (overrides: Record<string, unknown> = {}) => ({
        id: "fruit",
        type: "multipleChoiceSingle",
        headline: { default: "Pick one" },
        required: false,
        code: "fruit",
        shuffleOption: "none",
        choices: [
          { id: "apple", label: { default: "Apple" }, code: "1" },
          { id: "pear", label: { default: "Pear" }, code: "2" },
          { id: "plum", label: { default: "Plum" }, code: "3" },
        ],
        ...overrides,
      });
      const withElement = (element: unknown) => [{ id: "block1", name: "Block 1", elements: [element] }];
      const stored = (status: Survey["status"]) => ({
        ...mockSurveyOutput,
        status,
        blocks: withElement(choiceElement()),
      });
      const incoming = (element: unknown, status = "inProgress") =>
        ({ ...updateSurveyInput, status, blocks: withElement(element) }) as never;

      test.each([
        ["a question code", { code: "renamed" }, /question code "fruit"/],
        [
          "option text",
          {
            choices: [
              { id: "apple", label: { default: "Apples" }, code: "1" },
              { id: "pear", label: { default: "Pear" }, code: "2" },
              { id: "plum", label: { default: "Plum" }, code: "3" },
            ],
          },
          /text of option "apple"/,
        ],
        [
          "an answer code",
          {
            choices: [
              { id: "apple", label: { default: "Apple" }, code: "7" },
              { id: "pear", label: { default: "Pear" }, code: "2" },
              { id: "plum", label: { default: "Plum" }, code: "3" },
            ],
          },
          /answer code "1"/,
        ],
        [
          "an option deleted",
          {
            choices: [
              { id: "apple", label: { default: "Apple" }, code: "1" },
              { id: "pear", label: { default: "Pear" }, code: "2" },
            ],
          },
          /option "plum".*cannot be deleted/,
        ],
        ["the question type", { type: "multipleChoiceMulti" }, /type of question "fruit"/],
        [
          "an isDraft flag the stored element does not have",
          { isDraft: true, code: "renamed" },
          /question code/,
        ],
      ])("refuses %s on a published survey and does not write", async (_label, change, message) => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("inProgress"));

        const attempt = updateSurveyInternal(incoming(choiceElement(change)));

        await expect(attempt).rejects.toThrow(InvalidInputError);
        await expect(attempt).rejects.toThrow(/^published_survey_locked: /);
        await expect(attempt).rejects.toThrow(message);
        expect(prisma.survey.update).not.toHaveBeenCalled();
      });

      test.each(["paused", "completed"] as const)("also applies to a %s survey", async (status) => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored(status));

        await expect(
          updateSurveyInternal(incoming(choiceElement({ code: "renamed" }), status))
        ).rejects.toThrow(/^published_survey_locked: /);
      });

      test("does not apply to a draft", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("draft"));
        mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

        await updateSurveyInternal(incoming(choiceElement({ code: "renamed" }), "draft"), true);

        expect(prisma.survey.update).toHaveBeenCalledTimes(1);
      });

      test("saves an unlocked option text and keeps the replaced one as its earlier text (ADR 0069)", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("inProgress"));
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);
        const renamed = {
          choices: [
            {
              id: "apple",
              label: { default: "Apples" },
              code: "1",
              earlierLabels: { default: ["Sent by client"] },
            },
            { id: "pear", label: { default: "Pear" }, code: "2" },
            { id: "plum", label: { default: "Plum" }, code: "3" },
          ],
        };

        await updateSurveyInternal(incoming(choiceElement(renamed)), false, {
          unlockedOptionTexts: [
            { elementId: "fruit", list: "choices", optionId: "apple", language: "default" },
          ],
        });

        const written = prisma.survey.update.mock.calls[0][0].data.blocks as {
          elements: { choices: Record<string, unknown>[] }[];
        }[];
        expect(written[0].elements[0].choices[0]).toMatchObject({
          id: "apple",
          label: { default: "Apples" },
          earlierLabels: { default: ["Apple"] },
        });
      });

      test("allows adding an option and editing the headline on a published survey", async () => {
        mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(stored("inProgress"));
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

        await updateSurveyInternal(
          incoming(
            choiceElement({
              headline: { default: "Pick one, please" },
              choices: [...choiceElement().choices, { id: "fig", label: { default: "Fig" }, code: "4" }],
            })
          )
        );

        expect(prisma.survey.update).toHaveBeenCalledTimes(1);
      });
    });

    describe("Feedback source reconciliation (ENG-2064)", () => {
      // The blocks that come back from prisma.survey.update, deliberately distinguishable from the
      // caller's payload. Reconciling against the payload deletes mappings for questions that are
      // still stored: a partial update that omits blocks leaves them untouched in the database
      // (see the `updatedSurvey.blocks?.length` guard above), so its empty payload must not be read
      // as "this survey has no questions".
      const persistedBlocks: TSurveyBlock[] = [
        {
          id: "persisted-block",
          name: "Persisted",
          elements: [
            {
              id: "el-persisted",
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Persisted" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ];

      test("reconciles against the persisted blocks, not the caller's payload", async () => {
        // Draft + skipValidation is the survey editor's own save path, and the one that can send a
        // payload whose blocks differ from what ends up stored. ENG-1939/ENG-2115 gate BOTH sides of
        // the transition, so the stored survey and the payload both have to be drafts.
        vi.mocked(prisma.survey.findUnique, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          status: "draft",
        });
        vi.mocked(prisma.survey.update, { partial: true }).mockResolvedValueOnce({
          ...mockSurveyOutput,
          blocks: persistedBlocks,
        });

        await updateSurveyInternal({ ...updateSurveyInput, status: "draft", blocks: [] }, true);

        expect(scheduleFeedbackSourceReconciliation).toHaveBeenCalledWith(
          updateSurveyInput.id,
          mockSurveyOutput.workspaceId,
          persistedBlocks
        );
      });

      // Reconciliation runs after the survey row is committed, so it must not be able to turn a
      // successful save into a user-visible error. The helper owns that guarantee (it never
      // rejects — see reconcile.test.ts); this pins the ordering the guarantee depends on.
      test("reconciles only after the survey row has been written", async () => {
        prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
        prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

        await updateSurvey(updateSurveyInput);

        const updateOrder = vi.mocked(prisma.survey.update).mock.invocationCallOrder[0];
        const reconcileOrder = vi.mocked(scheduleFeedbackSourceReconciliation).mock.invocationCallOrder[0];
        expect(reconcileOrder).toBeGreaterThan(updateOrder);
      });
    });
  });

  /**
   * ENG-1839. This is the create-time layer `ZSurveyHiddenFields` deliberately cannot be: the same
   * schema parses surveys loaded from the database, so it has to stay lenient. Without a guard here,
   * `PUT /api/v1/management/surveys/<id>` creates a hidden field that can never receive a value.
   *
   * The grandfather cases are the load-bearing ones: surveys in production already declare
   * `country`, `url`, `source`, `browser`, and this ticket must not rename or break any of them.
   */
  describe("the embeddedFields carrier (ENG-3228)", () => {
    /** One typed, defaulted, locked ingested field — none of which the legacy columns can carry. */
    const typedPlan = {
      field: {
        key: null,
        name: "plan",
        source: "ingested" as const,
        dataType: "number" as const,
        defaultValue: 7,
        locked: true,
      },
      link: { storageKey: "plan" },
    };

    const updateWith = (embeddedFields: unknown[]) =>
      updateSurvey({ ...updateSurveyInput, embeddedFields } as never);

    test("writes authoritative rows and compatible legacy columns in the same transaction", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateWith([
        typedPlan,
        {
          field: {
            key: null,
            name: "score",
            source: "computed" as const,
            dataType: "number" as const,
            defaultValue: 3,
            locked: false,
          },
          link: { storageKey: "varscore0000000000000001" },
        },
      ]);

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: expect.arrayContaining([expect.objectContaining({ name: "score", value: 3 })]),
            hiddenFields: expect.objectContaining({ fieldIds: expect.any(Array) }),
          }),
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: "plan", dataType: "number", defaultValue: 7, locked: true }),
        })
      );
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "varscore0000000000000001" }) })
      );
    });

    test("refuses a payload whose derived columns would not load again", async () => {
      // The columns are re-parsed by `ZSurvey` on every read, so a derived variable name the legacy
      // schema refuses would store a survey that cannot be loaded.
      //
      // Refused twice over since ENG-2628: `surveyRefinement` validates the derived array, so
      // `validateInputs([updatedSurvey, ZSurvey])` raises first on this public entry point, and
      // `assertDerivedLegacyColumnsAreStorable` stays as the guard for the internal callers that
      // reach `updateSurveyInternal` without it. Asserted on the refusal and the absent write
      // rather than on which of the two got there first.
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);

      await expect(
        updateWith([
          {
            field: {
              key: null,
              name: "Not A Legal Variable Name",
              source: "computed" as const,
              dataType: "string" as const,
              defaultValue: "",
              locked: false,
            },
            link: { storageKey: "varbad000000000000000001" },
          },
        ])
      ).rejects.toThrow(/lowercase letters, numbers, and underscores/);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses two derived variables that would share a name", async () => {
      // `ZSurveyVariables` is only an array; the uniqueness rule lives on `ZStoredSurveyVariables`,
      // so a guard parsing the bare array would store a survey `ZSurvey` then refuses to load.
      // A local field and a shared one can reach the same legacy name from different columns.
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);

      await expect(
        updateWith([
          {
            field: {
              key: null,
              name: "plan_tier",
              source: "computed" as const,
              dataType: "string" as const,
              defaultValue: "",
              locked: false,
            },
            link: { storageKey: "varlocal00000000000000001" },
          },
          {
            field: {
              key: null,
              name: "plan_tier",
              source: "computed" as const,
              dataType: "string" as const,
              defaultValue: "",
              locked: false,
            },
            link: { storageKey: "varother00000000000000002" },
          },
        ])
      ).rejects.toThrow(/Variable names must be unique/);

      expect(prisma.survey.update).not.toHaveBeenCalled();
    });

    test("refuses a shared field with no row id before it writes anything", async () => {
      // `ZLinkedEmbeddedField` lets a shared entry omit `field.id`, and the reconcile refuses it —
      // but inside its transaction, which does not cover the segment writes above. Spending the
      // refusal first is what keeps a rejected update from half-applying. The save carries a segment
      // edit the survey could write (its own private segment), so a segment write before the refusal
      // would show up below.
      mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
      vi.mocked(prisma.segment.findUnique, { partial: true }).mockResolvedValue({
        workspaceId: updateSurveyInput.workspaceId,
      });
      const pendingFilters = [
        {
          id: "clf01234567890123456789099",
          connector: null,
          resource: {
            id: "clf11234567890123456789099",
            root: { type: "attribute", contactAttributeKey: "email" },
            qualifier: { operator: "equals" },
            value: "someone@example.com",
          },
        },
      ];

      await expect(
        updateSurveyInternal(
          {
            ...updateSurveyInput,
            status: "draft",
            type: "app",
            segment: { ...OWN_PRIVATE_SEGMENT, filters: pendingFilters },
            embeddedFields: [
              {
                field: {
                  key: "plan_tier",
                  name: "Plan tier",
                  source: "ingested" as const,
                  dataType: "string" as const,
                  defaultValue: null,
                  locked: false,
                },
                link: { storageKey: "plan_tier" },
              },
            ],
          } as never,
          true
        )
      ).rejects.toThrow(InvalidInputError);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    });

    test("a legacy payload reaches both authoritative rows and the compatible columns", async () => {
      prisma.survey.findUnique.mockResolvedValueOnce(mockSurveyOutput);
      prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

      await updateSurvey({
        ...updateSurveyInput,
        variables: [{ id: "clx000000000000000000001", name: "score", type: "number", value: 3 }],
      });

      expect(prisma.survey.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: expect.arrayContaining([expect.objectContaining({ name: "score", value: 3 })]),
            hiddenFields: expect.objectContaining({ fieldIds: expect.any(Array) }),
          }),
        })
      );
      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: "score", source: "computed", defaultValue: 3 }),
        })
      );
    });
  });
});
