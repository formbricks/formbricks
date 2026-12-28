import { expect, vi } from "vitest";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { buildAnswerPlan, serializeAnswers } from "../answers";
import type { TV3ResponseAnswer } from "../resources";

vi.mock("server-only", () => ({}));

export const i18n = (value: string, extra: Record<string, string> = {}) => ({ default: value, ...extra });

export const element = (over: Record<string, unknown>): TSurveyElement =>
  ({ headline: i18n("Headline"), required: false, ...over }) as unknown as TSurveyElement;

export const choice = (id: string, label: string) => ({ id, label: i18n(label) });

/** One block holding every element under test, so positions come out of a real flatten. */
export const planFor = (elements: TSurveyElement[], lookupKey = "default") =>
  buildAnswerPlan([{ id: "blk", name: "Block", elements }], lookupKey);

export const only = (
  elements: TSurveyElement[],
  data: Record<string, unknown>,
  ttc?: Record<string, number>
) => serializeAnswers(planFor(elements), data as never, ttc);

export const answer = (
  elements: TSurveyElement[],
  data: Record<string, unknown>,
  ttc?: Record<string, number>
) => {
  const { answers, unresolved } = only(elements, data, ttc);
  expect(unresolved, `unexpected unresolved: ${JSON.stringify(unresolved)}`).toEqual([]);
  return answers[0];
};

/**
 * Narrow the answer union to the variant carrying a given value field.
 *
 * `answers[0]` is the nine-member union, so `.selections` / `.fields` / `.rows` are not reachable on
 * it. `Extract<…, { elementType: "x" }>` does not work here: the grouped variants declare
 * `elementType` as a four-literal enum, so extracting on one literal yields `never` and every access
 * after it silently types as `never` while still compiling. The `in` operator narrows on the field
 * that actually distinguishes them.
 */
export const withSelections = (responseAnswer: TV3ResponseAnswer) => {
  if (!("selections" in responseAnswer))
    throw new Error(`expected a choice answer, got ${responseAnswer.elementType}`);
  return responseAnswer;
};
