import { textSurvey } from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { InvalidInputError } from "@formbricks/types/errors";
import { TResponseFilterCriteria, ZResponseFilterCriteria } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { buildWhereClause } from "./where-clause";

describe("Response Utils", () => {
  describe("buildWhereClause – data‐field filter operations", () => {
    test("includesOne: multiple choice multi with other choice selected", () => {
      const choiceSurvey: Partial<TSurvey> = {
        id: "s4",
        name: "ChoiceSurvey",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "qMulti",
                type: TSurveyElementTypeEnum.MultipleChoiceMulti,
                headline: { default: "Pick many" },
                required: false,
                choices: [
                  { id: "a", label: { default: "A" } },
                  { id: "b", label: { default: "B" } },
                  { id: "other", label: { default: "Other" } },
                ],
                shuffleOption: "none",
                isDraft: false,
              },
            ],
          },
        ],
        questions: [],
        type: "app",
        hiddenFields: { enabled: false, fieldIds: [] },
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId: "e4",
        createdBy: "u4",
        status: "inProgress",
      };

      const result = buildWhereClause(choiceSurvey as TSurvey, {
        data: { qMulti: { op: "includesOne", value: ["Other"] } },
      });

      // One probe per array position, each asserting the entry exists and is none of the predefined
      // labels. Exact toEqual, not arrayContaining: the old weak matcher is what let an unbounded
      // clause set pass as "correct" (ENG-3161).
      //
      // 11 positions, not 3: `choices.length` (a, b, other) plus OTHER_WRITE_IN_PROBE_SLACK. The
      // slack exists because a stored answer can be longer than the choice list — repeated entries,
      // or choices deleted after collection — and the write-in then sits past index 2.
      expect(result.AND).toEqual([
        {
          AND: [
            {
              OR: Array.from({ length: 11 }, (_unused, index) => ({
                AND: [
                  { data: { path: ["qMulti", String(index)], not: Prisma.DbNull } },
                  { data: { path: ["qMulti", String(index)], not: "A" } },
                  { data: { path: ["qMulti", String(index)], not: "B" } },
                ],
              })),
            },
          ],
        },
      ]);
    });

    test("includesOne: multiple choice single with other choice selected", () => {
      const choiceSurvey: Partial<TSurvey> = {
        id: "s5",
        name: "SingleChoiceSurvey",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "qSingle",
                type: TSurveyElementTypeEnum.MultipleChoiceSingle,
                headline: { default: "Pick one" },
                required: false,
                choices: [
                  { id: "a", label: { default: "A" } },
                  { id: "b", label: { default: "B" } },
                  { id: "other", label: { default: "Other" } },
                ],
                shuffleOption: "none",
                isDraft: false,
              },
            ],
          },
        ],
        questions: [],
        type: "app",
        hiddenFields: { enabled: false, fieldIds: [] },
        createdAt: new Date(),
        updatedAt: new Date(),
        workspaceId: "e5",
        createdBy: "u5",
        status: "inProgress",
      };

      const result = buildWhereClause(choiceSurvey as TSurvey, {
        data: { qSingle: { op: "includesOne", value: ["Other"] } },
      });

      expect(result.AND).toEqual([
        {
          AND: [
            {
              AND: [
                { NOT: { data: { path: ["qSingle"], equals: "A" } } },
                { NOT: { data: { path: ["qSingle"], equals: "B" } } },
              ],
            },
          ],
        },
      ]);
    });

    // Every record-shaped filter field is iterated per key by the builder, so the schema caps the
    // key count. These live here rather than in packages/types, which has no test runner.
    describe("filter record key caps (ENG-3161)", () => {
      // Each record field accepts its own condition shape, so the fixture varies per field.
      const CONDITION: Record<string, unknown> = {
        variables: { op: "isSet" },
        reserved: { op: "isSet" },
        meta: { op: "equals", value: "x" },
        contactAttributes: { op: "equals", value: "x" },
        data: { op: "submitted" },
        others: { op: "equals", value: "x" },
      };

      const withKeys = (field: string, count: number): unknown => ({
        [field]: Object.fromEntries(
          Array.from({ length: count }, (_unused, index) => [`k${index}`, CONDITION[field]])
        ),
      });

      // `variables` feeds buildVariableConditions, which emits a clause per recognised key. It was
      // the one record field missing from the refinement.
      test.each(Object.keys(CONDITION))("%s is capped at 500 keys", (field) => {
        expect(ZResponseFilterCriteria.safeParse(withKeys(field, 500)).success).toBe(true);
        expect(ZResponseFilterCriteria.safeParse(withKeys(field, 501)).success).toBe(false);
      });
    });

    test("dataAnd conditions apply alongside data on the same key", () => {
      const survey = {
        id: "s6",
        blocks: [],
        questions: [],
        hiddenFields: { enabled: false, fieldIds: [] },
      } as unknown as TSurvey;
      const result = buildWhereClause(survey, {
        data: { qRating: { op: "lessThan", value: 5 } },
        dataAnd: [{ key: "qRating", condition: { op: "greaterThan", value: 1 } }],
      });
      expect(result.AND).toEqual([
        {
          AND: [{ data: { path: ["qRating"], lt: 5 } }, { data: { path: ["qRating"], gt: 1 } }],
        },
      ]);
    });

    test("includesAll with Other needs the picked choices and a write-in", () => {
      const survey = {
        id: "s5",
        blocks: [
          {
            id: "b1",
            name: "Block 1",
            elements: [
              {
                id: "qMulti",
                type: TSurveyElementTypeEnum.MultipleChoiceMulti,
                headline: { default: "Pick many" },
                required: false,
                choices: [
                  { id: "a", label: { default: "A" } },
                  { id: "other", label: { default: "Other" } },
                ],
                shuffleOption: "none",
              },
            ],
          },
        ],
        questions: [],
        hiddenFields: { enabled: false, fieldIds: [] },
      } as unknown as TSurvey;

      const result = buildWhereClause(survey, {
        data: { qMulti: { op: "includesAll", value: ["A", "Other"] } },
      });

      expect(result.AND).toEqual([
        {
          AND: [
            { data: { path: ["qMulti"], array_contains: ["A"] } },
            {
              OR: Array.from({ length: 10 }, (_unused, index) => ({
                AND: [
                  { data: { path: ["qMulti", String(index)], not: Prisma.DbNull } },
                  { data: { path: ["qMulti", String(index)], not: "A" } },
                ],
              })),
            },
          ],
        },
      ]);
    });

    describe("includesOne: 'Other' clause budget (ENG-3161)", () => {
      /**
       * One choice element per id in `elementIds`, each carrying `choiceCount` predefined choices
       * (localized into every entry of `languages`) plus the "Other" choice.
       */
      const buildChoiceSurvey = (
        elementType: TSurveyElementTypeEnum.MultipleChoiceMulti | TSurveyElementTypeEnum.MultipleChoiceSingle,
        choiceCount: number,
        languages: string[] = ["default"],
        elementIds: string[] = ["q0"]
      ): TSurvey =>
        ({
          id: "sBudget",
          name: "BudgetSurvey",
          blocks: [
            {
              id: "block1",
              name: "Block 1",
              elements: elementIds.map((elementId) => ({
                id: elementId,
                type: elementType,
                headline: { default: "Pick" },
                required: false,
                choices: [
                  ...Array.from({ length: choiceCount }, (_unused, index) => ({
                    id: `c${index}`,
                    label: Object.fromEntries(
                      languages.map((language) => [language, `${language}-label-${index}`])
                    ),
                  })),
                  { id: "other", label: { default: "Other" } },
                ],
                shuffleOption: "none",
                isDraft: false,
              })),
            },
          ],
          questions: [],
          type: "app",
          hiddenFields: { enabled: false, fieldIds: [] },
          createdAt: new Date(),
          updatedAt: new Date(),
          workspaceId: "eBudget",
          createdBy: "uBudget",
          status: "inProgress",
        }) as unknown as TSurvey;

      const otherFilter = (elementIds: string[]): TResponseFilterCriteria => ({
        data: Object.fromEntries(
          elementIds.map((elementId) => [elementId, { op: "includesOne" as const, value: ["Other"] }])
        ),
      });

      // The multi branch probes (choices + 1 + SLACK) positions x (labels + 1) clauses, so a
      // monolingual element of c choices costs (c + 9)(c + 1): 9984 at c = 95, 10185 at c = 96.
      test("multi: a survey just inside the budget still builds", () => {
        const survey = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceMulti, 95);

        const result = buildWhereClause(survey, otherFilter(["q0"]));

        expect(result.AND).toHaveLength(1);
      });

      test("multi: a survey just past the budget is refused", () => {
        const survey = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceMulti, 96);

        expect(() => buildWhereClause(survey, otherFilter(["q0"]))).toThrow(InvalidInputError);
      });

      test("single: the label-count budget is enforced too", () => {
        const withinBudget = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceSingle, 10_000);
        expect(() => buildWhereClause(withinBudget, otherFilter(["q0"]))).not.toThrow();

        const pastBudget = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceSingle, 10_001);
        expect(() => buildWhereClause(pastBudget, otherFilter(["q0"]))).toThrow(InvalidInputError);
      });

      // The budget is per call, not per branch: filterCriteria.data is a record and every key is
      // expanded. This is the test that fails if the budget is ever made per-branch again.
      test("many individually-cheap filter keys still exhaust the budget", () => {
        const cheapIds = Array.from({ length: 5 }, (_unused, index) => `q${index}`);
        const cheapSurvey = buildChoiceSurvey(
          TSurveyElementTypeEnum.MultipleChoiceMulti,
          35,
          ["default"],
          cheapIds
        );
        // 5 x (44 x 36) = 7920, inside the budget.
        expect(() => buildWhereClause(cheapSurvey, otherFilter(cheapIds))).not.toThrow();

        const manyIds = Array.from({ length: 10 }, (_unused, index) => `q${index}`);
        const manySurvey = buildChoiceSurvey(
          TSurveyElementTypeEnum.MultipleChoiceMulti,
          35,
          ["default"],
          manyIds
        );
        // 10 x (44 x 36) = 15840, past the budget, though each key alone is far inside it.
        expect(() => buildWhereClause(manySurvey, otherFilter(manyIds))).toThrow(InvalidInputError);
      });

      // Tags are the other client-supplied list that expands one clause per entry — a relation
      // subquery each — so they are charged against the same budget rather than a separate cap.
      test("applied tags are charged against the budget too", () => {
        const survey = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceMulti, 2);
        const tags = (count: number): TResponseFilterCriteria => ({
          tags: { applied: Array.from({ length: count }, (_unused, index) => `tag-${index}`) },
        });

        expect(() => buildWhereClause(survey, tags(10_000))).not.toThrow();
        expect(() => buildWhereClause(survey, tags(10_001))).toThrow(InvalidInputError);
      });

      // Every language variant of every label is a separate clause, which is how a modest-looking
      // survey reached the old factorial blow-up at 11 labels.
      test("extra languages count against the budget", () => {
        const monolingual = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceMulti, 60);
        expect(() => buildWhereClause(monolingual, otherFilter(["q0"]))).not.toThrow();

        const trilingual = buildChoiceSurvey(TSurveyElementTypeEnum.MultipleChoiceMulti, 60, [
          "default",
          "de",
          "fr",
        ]);
        expect(() => buildWhereClause(trilingual, otherFilter(["q0"]))).toThrow(InvalidInputError);
      });
    });

    test("includesOne: regular choice match", () => {
      const result = buildWhereClause(textSurvey as TSurvey, {
        data: { qText: { op: "includesOne", value: ["A", "B"] } },
      });

      expect(result.AND).toEqual([
        {
          AND: [
            {
              OR: [
                {
                  OR: [
                    { data: { path: ["qText"], array_contains: ["A"] } },
                    { data: { path: ["qText"], equals: "A" } },
                  ],
                },
                {
                  OR: [
                    { data: { path: ["qText"], array_contains: ["B"] } },
                    { data: { path: ["qText"], equals: "B" } },
                  ],
                },
              ],
            },
          ],
        },
      ]);
    });
  });
});
