import { TEST_VISIBILITY, rawCreateBody } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "./prepare";
import { serializeV3SurveyResource } from "./serializers";

describe("the shared flow fixture's Embedded Data through v3 (ENG-6930)", () => {
  // Visibility fields are dropped as the route drops an exact echo of them; that is not under test here.
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);

  test("GET returns every field typed, the library link by its key, and its output patches back unchanged", () => {
    expect(resource.embeddedFields).toContainEqual({
      storageKey: SURVEY_FLOW_FIXTURE_IDS.hiddenFields.planTier,
      key: "plan_tier",
      name: "Plan tier",
      source: "ingested",
      dataType: "string",
      defaultValue: "free",
      locked: true,
    });

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, resource);

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(preparation.document.embeddedFields).toEqual(resource.embeddedFields);
    expect(preparation.document.variables).toEqual(surveyFlowFixture.variables);
    expect(preparation.document.hiddenFields).toEqual(surveyFlowFixture.hiddenFields);
  });

  test("an echo that edits one format and not the other is refused, naming the path", () => {
    const variables = surveyFlowFixture.variables.map((variable) =>
      variable.id === SURVEY_FLOW_FIXTURE_IDS.variables.segment ? { ...variable, name: "audience" } : variable
    );

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { ...resource, variables });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("embeddedFields");
    expect(preparation.validation.invalidParams.map((param) => param.name)).toEqual(["variables.2.name"]);
  });
});

describe("Set value expressions through v3 (ENG-6935)", () => {
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);

  test("GET returns the expression trees and the computed date, and its output patches back unchanged", () => {
    const fixtureRules = surveyFlowFixture.blocks.flatMap((block) => block.logic ?? []);
    const resourceRules = (resource.blocks as unknown as typeof surveyFlowFixture.blocks).flatMap(
      (block) => block.logic ?? []
    );
    const scoreStep = (rules: typeof fixtureRules) =>
      rules.find((rule) => rule.id === SURVEY_FLOW_FIXTURE_IDS.setValue.scoreRule);

    expect(scoreStep(resourceRules)).toEqual(scoreStep(fixtureRules));
    expect(resource.embeddedFields).toContainEqual(
      expect.objectContaining({
        storageKey: SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt,
        source: "computed",
        dataType: "date",
      })
    );
    // json-shapes §6: the legacy projection leaves the computed date out.
    expect(resource.variables.map((variable) => variable.id)).not.toContain(
      SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt
    );

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, resource);

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    expect(scoreStep(preparation.document.blocks.flatMap((block) => block.logic ?? []))).toEqual(
      scoreStep(fixtureRules)
    );
  });

  // A patch without `embeddedFields` still reads the stored computed date, which the legacy
  // `variables` cannot carry: the reference check gets the survey's typed rows.
  test("publishing the draft by status alone reads its computed date as declared", () => {
    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { status: "inProgress" });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
  });

  test("a blocks-only edit may add a rule on the computed date", () => {
    const blocks = structuredClone(resource.blocks) as unknown as typeof surveyFlowFixture.blocks;
    blocks[0].logic = [
      ...(blocks[0].logic ?? []),
      {
        id: "cldaterule1234567890123456",
        conditions: {
          id: "cldategroup123456789012345",
          connector: "and",
          conditions: [
            {
              id: "cldatecond1234567890123456",
              leftOperand: { type: "variable", value: SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt },
              operator: "isAfter",
              rightOperand: { type: "static", value: "2026-01-01" },
            },
          ],
        },
        actions: [
          {
            id: "cldateaction12345678901234",
            objective: "jumpToBlock",
            target: SURVEY_FLOW_FIXTURE_IDS.endings.thanks,
          },
        ],
      },
    ];

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { blocks });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
  });

  test("an embeddedFields edit dropping the date its rules still use is refused, live too", () => {
    const live = { ...surveyFlowFixture, status: "inProgress" } as TSurvey;
    const embeddedFields = resource.embeddedFields.filter(
      (field) => field.storageKey !== SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt
    );

    const preparation = prepareV3SurveyPatchInput(live, { embeddedFields });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("request");
    expect(preparation.validation.invalidParams.map((param) => param.reason).join("\n")).toContain(
      SURVEY_FLOW_FIXTURE_IDS.variables.signedUpAt
    );
  });

  const createWithExpression = (expression: unknown) =>
    prepareV3SurveyCreateInput({
      ...rawCreateBody,
      embeddedFields: [
        { storageKey: "clscore1234567890123456789", name: "score", source: "computed", dataType: "number" },
      ],
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          logic: [
            {
              id: "cllog123456789012345678901",
              conditions: { id: "clgrp123456789012345678901", connector: "and", conditions: [] },
              actions: [
                {
                  id: "clact123456789012345678901",
                  objective: "calculate",
                  variableId: "clscore1234567890123456789",
                  operator: "assign",
                  value: { type: "expression", value: expression },
                },
              ],
            },
          ],
        },
      ],
    });
  const failedNames = (preparation: ReturnType<typeof createWithExpression>) =>
    preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name);
  const valuePath = "blocks.0.logic.0.actions.0.value.value";

  test("create accepts an always-run Set value step", () => {
    expect(
      createWithExpression({
        type: "call",
        fn: "round",
        args: [
          {
            type: "call",
            fn: "divide",
            args: [
              { type: "static", value: 7 },
              { type: "static", value: 2 },
            ],
          },
        ],
      }).ok
    ).toBe(true);
  });

  test("an unknown key on a tree node is refused at its path", () => {
    expect(
      failedNames(
        createWithExpression({
          type: "call",
          fn: "add",
          args: [
            { type: "static", value: 1, note: "x" },
            { type: "static", value: 2 },
          ],
          label: "sum",
        })
      )
    ).toEqual(expect.arrayContaining([`${valuePath}.label`, `${valuePath}.args.0.note`]));
  });

  // ENG-4100's bounded parse checks a union this big branch by branch and reports the branch the value
  // most plausibly belongs to, so the exact path is the parser's choice. What this guards: the request is
  // a 400 at the action's value, never a stack overflow (a 500). The routes also cap nesting at 256 levels
  // before parsing (`array-budget.ts`).
  const actionValuePath = "blocks.0.logic.0.actions.0.value";

  test("a tree thousands of levels deep is a 400 at the action's value, not a 500", () => {
    let tree: unknown = { type: "static", value: 1 };
    for (let level = 0; level < 20_000; level++) tree = { type: "call", fn: "abs", args: [tree] };

    const names = failedNames(createWithExpression(tree));
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name.startsWith(actionValuePath))).toBe(true);
  });

  test("a wide tree hiding a deep tail past the node limit is a 400 at the action's value, not a 500", () => {
    let tail: unknown = { type: "static", value: 1 };
    for (let level = 0; level < 20_000; level++) tail = { type: "call", fn: "abs", args: [tail] };
    // 4 × (1 + 50) shallow nodes before the tail: past the node limit before the walk reaches it.
    const shallow = Array.from({ length: 4 }, () => ({
      type: "call",
      fn: "add",
      args: Array.from({ length: 50 }, () => ({ type: "static", value: 1 })),
    }));

    const names = failedNames(createWithExpression({ type: "call", fn: "add", args: [...shallow, tail] }));
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((name) => name.startsWith(actionValuePath))).toBe(true);
  });

  test("a wrong argument count and text in arithmetic are refused at their paths", () => {
    expect(failedNames(createWithExpression({ type: "call", fn: "abs", args: [] }))).toEqual([
      `${valuePath}.args`,
    ]);
    expect(
      failedNames(
        createWithExpression({
          type: "call",
          fn: "add",
          args: [
            { type: "static", value: 1 },
            { type: "element", value: "satisfaction" },
          ],
        })
      )
    ).toEqual([`${valuePath}.args.1`]);
  });
});

describe("Set value on a true/false field through v3 (ENG-6973)", () => {
  const createWithBooleanStep = (action: Record<string, unknown>) =>
    prepareV3SurveyCreateInput({
      ...rawCreateBody,
      embeddedFields: [
        {
          storageKey: "clqualified123456789012345",
          name: "qualified",
          source: "computed",
          dataType: "boolean",
          defaultValue: false,
        },
        { name: "is_pro", source: "ingested", dataType: "boolean" },
      ],
      blocks: [
        {
          ...rawCreateBody.blocks[0],
          logic: [
            {
              id: "cllog123456789012345678901",
              conditions: { id: "clgrp123456789012345678901", connector: "and", conditions: [] },
              actions: [
                {
                  id: "clact123456789012345678901",
                  objective: "calculate",
                  variableId: "clqualified123456789012345",
                  operator: "assign",
                  ...action,
                },
              ],
            },
          ],
        },
      ],
    });
  const reasons = (preparation: ReturnType<typeof createWithBooleanStep>) =>
    preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.reason);

  test("create accepts True, False and another true/false field", () => {
    expect(reasons(createWithBooleanStep({ value: { type: "static", value: true } }))).toEqual([]);
    expect(reasons(createWithBooleanStep({ value: { type: "static", value: false } }))).toEqual([]);
    expect(reasons(createWithBooleanStep({ value: { type: "hiddenField", value: "is_pro" } }))).toEqual([]);
  });

  // A patch without `embeddedFields` reads the stored computed true/false field, which the legacy
  // `variables` cannot carry, as it reads a computed date.
  test("publishing by status alone reads a stored computed true/false field as declared", () => {
    const qualified = "flowvarqualified00000001";
    const survey = structuredClone<TSurvey>(surveyFlowFixture);
    survey.embeddedFields = [
      ...(survey.embeddedFields ?? []),
      {
        field: {
          key: null,
          name: "qualified",
          source: "computed",
          dataType: "boolean",
          defaultValue: null,
          locked: false,
        },
        link: { storageKey: qualified },
      },
    ];
    survey.blocks[0].logic = [
      {
        id: "clboolrule1234567890123456",
        conditions: { id: "clboolgroup123456789012345", connector: "and", conditions: [] },
        actions: [
          {
            id: "clboolaction12345678901234",
            objective: "calculate",
            variableId: qualified,
            operator: "assign",
            value: { type: "static", value: true },
          },
        ],
      },
    ];

    // The same step before the first question: start rules read the stored field too.
    survey.startLogic = structuredClone(survey.blocks[0].logic);

    const preparation = prepareV3SurveyPatchInput(survey, { status: "inProgress" });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
  });

  // PATCH skips the save's refinement, so the reference validation refuses True or False on a
  // field of another type itself.
  test("a patch refuses True or False on a number field", () => {
    const survey = structuredClone<TSurvey>(surveyFlowFixture);
    survey.blocks[0].logic = [
      {
        id: "clboolrule1234567890123456",
        conditions: { id: "clboolgroup123456789012345", connector: "and", conditions: [] },
        actions: [
          {
            id: "clboolaction12345678901234",
            objective: "calculate",
            variableId: SURVEY_FLOW_FIXTURE_IDS.variables.score,
            operator: "assign",
            value: { type: "static", value: true },
          },
        ],
      },
    ];

    const preparation = prepareV3SurveyPatchInput(survey, { status: "inProgress" });

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic.0.actions.0.value",
        reason: "Conditional Logic: True or False can only be set on a true/false field",
      }),
    ]);
  });

  test("a patch refuses copying a computed true/false field into a number field", () => {
    const qualified = "flowvarqualified00000001";
    const survey = structuredClone<TSurvey>(surveyFlowFixture);
    survey.embeddedFields = [
      ...(survey.embeddedFields ?? []),
      {
        field: {
          key: null,
          name: "qualified",
          source: "computed",
          dataType: "boolean",
          defaultValue: null,
          locked: false,
        },
        link: { storageKey: qualified },
      },
    ];
    const copyInto = (value: string) => {
      survey.blocks[0].logic = [
        {
          id: "clboolrule1234567890123456",
          conditions: { id: "clboolgroup123456789012345", connector: "and", conditions: [] },
          actions: [
            {
              id: "clboolaction12345678901234",
              objective: "calculate",
              variableId: SURVEY_FLOW_FIXTURE_IDS.variables.score,
              operator: "assign",
              value: { type: "variable", value },
            },
          ],
        },
      ];
      const preparation = prepareV3SurveyPatchInput(survey, { status: "inProgress" });
      return preparation.ok ? [] : preparation.validation.invalidParams;
    };

    expect(copyInto(qualified)).toEqual([
      expect.objectContaining({
        name: "blocks.0.logic.0.actions.0.value",
        reason: "Conditional Logic: A true/false field can only be copied to another true/false field",
      }),
    ]);
    // A number field copied into a number field is unchanged.
    expect(copyInto(SURVEY_FLOW_FIXTURE_IDS.variables.tenureDays)).toEqual([]);
  });

  test("True or False carries only type and value: any other key is refused at its path", () => {
    const preparation = createWithBooleanStep({
      value: { type: "static", value: true, columnId: "c1", note: "x" },
    });

    expect(preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name)).toEqual(
      expect.arrayContaining([
        "blocks.0.logic.0.actions.0.value.columnId",
        "blocks.0.logic.0.actions.0.value.note",
      ])
    );
  });

  test("create refuses text, another operator and an expression", () => {
    for (const action of [
      { value: { type: "static", value: "true" } },
      { operator: "concat", value: { type: "hiddenField", value: "is_pro" } },
      { value: { type: "expression", value: { type: "static", value: "x" } } },
    ]) {
      expect(reasons(createWithBooleanStep(action)).join("\n")).toContain(
        "A true/false field is set to True"
      );
    }
  });
});
