import { bench, describe } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TConditionGroup, TSingleCondition } from "@formbricks/types/surveys/logic";
import { evaluateLogic } from "./utils";

/**
 * Survey logic evaluation, as the quota and response pipeline run it on every submitted response
 * (ENG-3802).
 *
 * Warn-only: `.github/workflows/benchmarks.yml` runs this file five times on the PR's merge base and on
 * its head, and comments on the PR when the head's median is more than 25% slower. It is not a required
 * check.
 */

const ELEMENTS = 30;

const choices = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, label: { default: `Option ${i}` } }));

const elementOf = (i: number) => {
  switch (i % 3) {
    case 0:
      return {
        id: `q${i}`,
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: `Question ${i}` },
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      };
    case 1:
      return {
        id: `q${i}`,
        type: TSurveyElementTypeEnum.MultipleChoiceMulti,
        headline: { default: `Question ${i}` },
        required: false,
        choices,
        shuffleOption: "none",
      };
    default:
      return {
        id: `q${i}`,
        type: TSurveyElementTypeEnum.Rating,
        headline: { default: `Question ${i}` },
        required: false,
        scale: "number",
        range: 10,
      };
  }
};

const variables = [
  { id: "score", name: "score", type: "number" as const, value: 0 },
  { id: "segment", name: "segment", type: "text" as const, value: "" },
];

const survey = {
  id: "bench-survey",
  name: "Benchmark survey",
  type: "link",
  status: "inProgress",
  blocks: Array.from({ length: ELEMENTS / 3 }, (_, b) => ({
    id: `block${b}`,
    name: `Block ${b}`,
    elements: [0, 1, 2].map((k) => elementOf(b * 3 + k)),
  })),
  endings: [],
  hiddenFields: { enabled: true, fieldIds: ["source"] },
  variables,
  embeddedFields: embeddedFieldsFromLegacyInput({
    variables,
    hiddenFields: { enabled: true, fieldIds: ["source"] },
  }),
  languages: [],
  triggers: [],
  segment: null,
} as unknown as TJsWorkspaceStateSurvey;

const data: TResponseData = { source: "newsletter" };
for (let i = 0; i < ELEMENTS; i++) {
  if (i % 3 === 0) data[`q${i}`] = `answer ${i}`;
  else if (i % 3 === 1) data[`q${i}`] = ["Option 1", "Option 4"];
  else data[`q${i}`] = (i % 10) + 1;
}
const variablesData: TResponseVariables = { score: 42, segment: "pro" };

const conditionFor = (i: number): TSingleCondition => {
  switch (i % 3) {
    case 0:
      return {
        id: `c${i}`,
        leftOperand: { type: "element", value: `q${i}` },
        operator: "equals",
        rightOperand: { type: "static", value: `answer ${i}` },
      };
    case 1:
      return {
        id: `c${i}`,
        leftOperand: { type: "element", value: `q${i}` },
        operator: "includesOneOf",
        rightOperand: { type: "static", value: ["c1", "c2"] },
      };
    default:
      return {
        id: `c${i}`,
        leftOperand: { type: "element", value: `q${i}` },
        operator: "isGreaterThan",
        rightOperand: { type: "static", value: 3 },
      };
  }
};

// A realistic rule: every answer checked (AND), plus an OR group over a variable and a hidden field.
const conditions: TConditionGroup = {
  id: "root",
  connector: "and",
  conditions: [
    ...Array.from({ length: ELEMENTS }, (_, i) => conditionFor(i)),
    {
      id: "nested",
      connector: "or",
      conditions: [
        {
          id: "v1",
          leftOperand: { type: "variable", value: "score" },
          operator: "isGreaterThan",
          rightOperand: { type: "static", value: 100 },
        },
        {
          id: "h1",
          leftOperand: { type: "hiddenField", value: "source" },
          operator: "equals",
          rightOperand: { type: "static", value: "newsletter" },
        },
      ],
    },
  ],
};

describe("Survey logic", () => {
  // The sizes are in the name: a PR that changes them shows a new benchmark, not a false regression.
  bench(`evaluateLogic: ${ELEMENTS + 2} conditions over ${ELEMENTS} answers`, () => {
    evaluateLogic(survey, data, variablesData, conditions, "default");
  });
});
