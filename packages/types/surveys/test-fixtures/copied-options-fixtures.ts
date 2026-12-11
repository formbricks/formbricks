import { expect } from "vitest";
import { type TSurvey, ZSurvey } from "../types";
import { surveyFlowFixture } from "./survey-flow-fixture";

/**
 * Shared fixtures for the copied-options tests: one earlier multi select that questions copy from
 * (`sourceMulti`), the "picked in the source" show-if it turns into, and the small readers the two
 * suites (`copied-options.test.ts`, `copied-options-fill.test.ts`) both need.
 */

export type TElementRecord = Record<string, unknown>;

/** The fixture survey with one change, so a test never mutates the shared fixture. */
export const withSurvey = (patch: (survey: TSurvey) => void): TSurvey => {
  const survey = structuredClone(surveyFlowFixture);
  patch(survey);
  return survey;
};

export const element = (survey: TSurvey, blockIdx: number, elementIdx: number) =>
  survey.blocks[blockIdx].elements[elementIdx] as unknown as TElementRecord;

/** What the survey schema says about a document, as `{ path, message }` pairs. */
export const issuesOf = (survey: TSurvey) =>
  (ZSurvey.safeParse(survey).error?.issues ?? []).map((issue) => ({
    path: issue.path,
    message: issue.message,
  }));

export const COPIED_FROM = (blockIdx: number, elementIdx: number) => [
  "blocks",
  blockIdx,
  "elements",
  elementIdx,
  "optionsCopiedFrom",
];

let sequence = 0;
/** A fresh id per call: the fill and the copies each mint their own, so tests never share one. */
export const nextId = () => {
  sequence += 1;
  return `copiedid${String(sequence).padStart(16, "0")}`;
};

/** An earlier multi select whose two real options sit next to the reserved `other` and `none`. */
export const sourceMulti = {
  id: "brands",
  type: "multipleChoiceMulti",
  choices: [
    { id: "acme", label: { default: "Acme", de: "Acme DE" }, code: "1" },
    { id: "globex", label: { default: "Globex", de: "Globex DE" }, code: "2", hidden: true },
    { id: "other", label: { default: "Other" }, code: "3" },
    { id: "none", label: { default: "None" }, code: "4" },
  ],
};

const anyId: unknown = expect.any(String);

/** The show-if a copied option carries: "picked in `brands`" with `operator` and `value`. */
export const pickedIn = (operator: string, value: string | string[]) => ({
  id: anyId,
  connector: "and",
  conditions: [
    {
      id: anyId,
      leftOperand: { type: "element", value: "brands" },
      operator,
      rightOperand: { type: "static", value },
    },
  ],
});
