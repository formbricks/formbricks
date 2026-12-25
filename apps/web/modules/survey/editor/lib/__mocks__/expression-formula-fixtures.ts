import { type TExpression } from "@formbricks/types/surveys/expressions";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { getFormulaReferences, parseFormula } from "../expression-formula";

export const ids = SURVEY_FLOW_FIXTURE_IDS;
export const references = getFormulaReferences(surveyFlowFixture);
export const parse = (text: string) => parseFormula(text, references);
export const tree = (text: string): TExpression => {
  const result = parse(text);
  if (!result.ok) throw new Error(`${text}: ${result.error.code} at ${String(result.error.position)}`);
  return result.expression;
};

export const num = (value: number) => ({ type: "static", value });
export const answer = (elementId: string) => ({ type: "element", value: elementId });
export const call = (fn: string, ...args: unknown[]) => ({ type: "call", fn, args });
