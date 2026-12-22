import {
  ANSWER_KINDS,
  TENANT_FILTER,
  type TEmbeddedDimensionSpec,
  securityContext,
} from "./__mocks__/cube-query-rewrite-fixtures";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const require = createRequire(import.meta.url);
const cubeConfigPath = require.resolve("../../../../../../../docker/cube/cube.js");

const cubeConfig = require(cubeConfigPath) as {
  queryRewrite: (
    query: Record<string, unknown>,
    context: { securityContext?: Record<string, unknown> }
  ) => Record<string, unknown>;
  contextToAppId: (context: { securityContext?: Record<string, unknown> }) => string;
  compilerCacheSize?: number;
  maxCompiledMembers?: number;
  getEmbeddedDimensionSpecs: (compileContext: {
    securityContext?: Record<string, unknown>;
  }) => TEmbeddedDimensionSpec[];
  getEmbeddedContainmentSql: (keyLiteral: string, values: string[]) => string;
  getEmbeddedKeys: (securityContext?: Record<string, unknown>) => string[];
  toSafeSqlStringLiteral: (value: string) => string;
  toSafeNumericSql: (textSql: string) => string;
  ANSWER_FILTER_ALIAS_COUNT: number;
};
const { queryRewrite } = cubeConfig;
const answerContext = { securityContext: { ...securityContext, answerKinds: ANSWER_KINDS } };
const answer = (operator: string, values: string[]) => ({
  member: "FeedbackRecords.answer",
  operator,
  values,
});

describe("cube queryRewrite: answer filters", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("expands a single-select rule onto its own alias, keyed on field_id and value_id", () => {
    const rewritten = queryRewrite(
      { measures: ["FeedbackRecords.npsScore"], filters: [answer("equals", ["q_delivery:opt_late"])] },
      answerContext
    );

    expect(rewritten.filters).toEqual([
      {
        and: [
          { member: "AnswerFilter1.fieldId", operator: "equals", values: ["q_delivery"] },
          { member: "AnswerFilter1.valueId", operator: "equals", values: ["opt_late"] },
        ],
      },
      TENANT_FILTER,
    ]);
  });

  test("keeps 'is not' on the answered question, so an unanswered submission never matches", () => {
    const rewritten = queryRewrite(
      { measures: ["FeedbackRecords.count"], filters: [answer("notEquals", ["q_delivery:opt_late"])] },
      answerContext
    );

    expect(rewritten.filters).toEqual([
      {
        and: [
          { member: "AnswerFilter1.fieldId", operator: "equals", values: ["q_delivery"] },
          { member: "AnswerFilter1.valueId", operator: "notEquals", values: ["opt_late"] },
        ],
      },
      TENANT_FILTER,
    ]);
  });

  test("maps multi-select 'contains' and 'is any of' to <question>__<option> on the field group", () => {
    const rewritten = queryRewrite(
      { measures: ["FeedbackRecords.count"], filters: [answer("equals", ["q_feat:opt_a", "q_feat:opt_c"])] },
      answerContext
    );

    expect(rewritten.filters).toEqual([
      {
        and: [
          { member: "AnswerFilter1.fieldGroupId", operator: "equals", values: ["q_feat"] },
          { member: "AnswerFilter1.fieldId", operator: "equals", values: ["q_feat__opt_a", "q_feat__opt_c"] },
        ],
      },
      TENANT_FILTER,
    ]);
  });

  test("puts number rules on the number column", () => {
    const rewritten = queryRewrite(
      {
        measures: ["FeedbackRecords.count"],
        filters: [answer("equals", ["q_nps:9", "q_nps:10"]), answer("notEquals", ["q_nps:0"])],
      },
      answerContext
    );

    expect(rewritten.filters).toEqual([
      {
        and: [
          { member: "AnswerFilter1.fieldId", operator: "equals", values: ["q_nps"] },
          { member: "AnswerFilter1.valueNumber", operator: "equals", values: ["9", "10"] },
        ],
      },
      {
        and: [
          { member: "AnswerFilter2.fieldId", operator: "equals", values: ["q_nps"] },
          { member: "AnswerFilter2.valueNumber", operator: "notEquals", values: ["0"] },
        ],
      },
      TENANT_FILTER,
    ]);
  });

  test("knows no yes/no kind: no question type stores one, so a token naming it is refused", () => {
    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"], filters: [answer("equals", ["q_yn:true"])] },
        { securityContext: { ...securityContext, answerKinds: { q_yn: "boolean" } } }
      )
    ).toThrow(/no known kind/);
  });

  test("gives every rule its own alias through nested and/or groups, next to ordinary filters", () => {
    const rewritten = queryRewrite(
      {
        measures: ["FeedbackRecords.count"],
        filters: [
          {
            or: [
              answer("equals", ["q_delivery:opt_late"]),
              {
                and: [
                  answer("equals", ["q_feat:opt_a"]),
                  { member: "FeedbackRecords.fieldId", operator: "equals", values: ["q_nps"] },
                ],
              },
            ],
          },
        ],
      },
      answerContext
    );

    expect(rewritten.filters).toEqual([
      {
        or: [
          {
            and: [
              { member: "AnswerFilter1.fieldId", operator: "equals", values: ["q_delivery"] },
              { member: "AnswerFilter1.valueId", operator: "equals", values: ["opt_late"] },
            ],
          },
          {
            and: [
              {
                and: [
                  { member: "AnswerFilter2.fieldGroupId", operator: "equals", values: ["q_feat"] },
                  { member: "AnswerFilter2.fieldId", operator: "equals", values: ["q_feat__opt_a"] },
                ],
              },
              { member: "FeedbackRecords.fieldId", operator: "equals", values: ["q_nps"] },
            ],
          },
        ],
      },
      TENANT_FILTER,
    ]);
  });

  test("allows exactly as many rules as there are aliases", () => {
    const rules = (count: number) =>
      Array.from({ length: count }, (_, index) => answer("equals", [`q_delivery:opt_${index}`]));
    const { ANSWER_FILTER_ALIAS_COUNT } = cubeConfig;

    const rewritten = queryRewrite(
      { measures: ["FeedbackRecords.count"], filters: rules(ANSWER_FILTER_ALIAS_COUNT) },
      answerContext
    );
    expect(JSON.stringify(rewritten.filters)).toContain(`AnswerFilter${ANSWER_FILTER_ALIAS_COUNT}.`);

    expect(() =>
      queryRewrite(
        { measures: ["FeedbackRecords.count"], filters: rules(ANSWER_FILTER_ALIAS_COUNT + 1) },
        answerContext
      )
    ).toThrow(/at most 25 answer rules/);
  });

  test.each([
    [
      "a question the token gives no kind for",
      [answer("equals", ["q_unknown:x"])],
      answerContext,
      /no known kind/,
    ],
    [
      "a token without answer kinds",
      [answer("equals", ["q_delivery:opt_late"])],
      { securityContext },
      /no known kind/,
    ],
    [
      "two questions in one rule",
      [answer("equals", ["q_delivery:a", "q_nps:9"])],
      answerContext,
      /exactly one question/,
    ],
    [
      "a value without a question",
      [answer("equals", ["opt_late"])],
      answerContext,
      /<questionId>:<valueKey>/,
    ],
    [
      "a value without a value key",
      [answer("equals", ["q_delivery:"])],
      answerContext,
      /<questionId>:<valueKey>/,
    ],
    ["no values", [answer("equals", [])], answerContext, /at least one value/],
    [
      "an operator other than equals/notEquals",
      [answer("contains", ["q_delivery:x"])],
      answerContext,
      /equals or notEquals/,
    ],
    [
      "multi-select 'does not contain'",
      [answer("notEquals", ["q_feat:opt_a"])],
      answerContext,
      /takes equals only/,
    ],
    ["a non-number on a number question", [answer("equals", ["q_nps:high"])], answerContext, /takes numbers/],
  ])("refuses %s", (_label, filters, context, error) => {
    expect(() => queryRewrite({ measures: ["FeedbackRecords.count"], filters }, context)).toThrow(error);
  });

  test("takes the question id up to the first colon, so value keys may contain one", () => {
    const rewritten = queryRewrite(
      { measures: ["FeedbackRecords.count"], filters: [answer("equals", ["q_delivery:opt:with:colons"])] },
      answerContext
    );

    expect(JSON.stringify(rewritten.filters)).toContain('"values":["opt:with:colons"]');
  });

  test.each([
    [
      "an answer-filter alias",
      {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "AnswerFilter3.valueId", operator: "equals", values: ["x"] }],
      },
    ],
    [
      "an embedded equals twin",
      {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "FeedbackRecords.edc_plan_64879f7d", operator: "notEquals", values: ["x"] }],
      },
    ],
    [
      "an embedded normalized twin",
      {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "FeedbackRecords.edv_plan_64879f7d", operator: "equals", values: ["x"] }],
      },
    ],
    [
      "the answer member as a dimension",
      { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.answer"] },
    ],
    [
      "the answer member in an order",
      { measures: ["FeedbackRecords.count"], order: [["FeedbackRecords.answer", "asc"]] },
    ],
    // The topic cubes carry no tenant member, so naming one directly would skip the tenant filter.
    ["a record-topic member on its own", { dimensions: ["RecordTopic.topic"] }],
    [
      "a record-topic member next to a FeedbackRecords measure",
      { measures: ["FeedbackRecords.count"], dimensions: ["RecordTopic.subtopic"] },
    ],
    [
      "a response-topic member in a filter",
      {
        measures: ["FeedbackRecords.count"],
        filters: [{ member: "ResponseTopic.topic", operator: "equals", values: ["Billing"] }],
      },
    ],
  ])("refuses %s, which a caller may not name", (_label, query) => {
    expect(() => queryRewrite(query, answerContext)).toThrow(/reserved member|filter only/);
  });

  test("leaves a query without answer rules exactly as before", () => {
    const query = {
      measures: ["FeedbackRecords.npsScore"],
      dimensions: ["FeedbackRecords.sourceName"],
      filters: [
        { member: "FeedbackRecords.fieldId", operator: "equals", values: ["q_nps"] },
        { or: [{ member: "FeedbackRecords.valueNumber", operator: "gte", values: ["9"] }] },
      ],
    };

    expect(queryRewrite(query, answerContext)).toEqual({
      ...query,
      filters: [...query.filters, TENANT_FILTER],
    });
  });
});
