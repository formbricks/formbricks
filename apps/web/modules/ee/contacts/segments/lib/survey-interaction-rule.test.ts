import { describe, expect, test } from "vitest";
import {
  getSelectableRuleSurveys,
  getSurveyInteractionRuleLock,
  hasLockedSurveyInteractionRule,
} from "./survey-interaction-rule";

const VISIBLE = "clvisible0000000000000001";
const RESTRICTED = "clrestricted0000000000001";
const OWN = "clownsurvey00000000000001";

describe("getSurveyInteractionRuleLock (ENG-7539)", () => {
  test("locks a rule whose surveys are all hidden behind a chip, without asking for a survey", () => {
    expect(getSurveyInteractionRuleLock({ surveyIds: [], hiddenSurveyCount: 2 })).toEqual({
      isLocked: true,
      hiddenSurveyCount: 2,
      showsHiddenSurveysChip: true,
      showsMoreHiddenSurveysNote: false,
      needsSurveySelection: false,
    });
  });

  test("locks a partly hidden rule as a whole, showing its visible surveys read-only with a note", () => {
    expect(getSurveyInteractionRuleLock({ surveyIds: [VISIBLE], hiddenSurveyCount: 1 })).toEqual({
      isLocked: true,
      hiddenSurveyCount: 1,
      showsHiddenSurveysChip: false,
      showsMoreHiddenSurveysNote: true,
      needsSurveySelection: false,
    });
  });

  test("leaves a rule with no hidden survey unlocked, asking for a survey when it names none", () => {
    expect(getSurveyInteractionRuleLock({ surveyIds: [VISIBLE] })).toMatchObject({
      isLocked: false,
      showsHiddenSurveysChip: false,
      showsMoreHiddenSurveysNote: false,
      needsSurveySelection: false,
    });
    expect(getSurveyInteractionRuleLock({ surveyIds: [] }).needsSurveySelection).toBe(true);
  });
});

describe("getSelectableRuleSurveys (ENG-7539)", () => {
  const surveys = [
    { id: VISIBLE, restricted: false },
    { id: RESTRICTED, restricted: true },
    { id: OWN, restricted: true },
  ];

  test("doesn't offer a Restricted survey the rule doesn't already name", () => {
    expect(getSelectableRuleSurveys(surveys, { surveyIds: [VISIBLE] })).toEqual([surveys[0]]);
  });

  test("offers a Restricted survey the rule already names, and a private segment's own survey", () => {
    expect(getSelectableRuleSurveys(surveys, { surveyIds: [RESTRICTED], ownSurveyId: OWN })).toEqual(surveys);
  });
});

describe("hasLockedSurveyInteractionRule (ENG-7539)", () => {
  const rule = (hiddenSurveyCount?: number) => ({
    id: "f",
    connector: null,
    resource: {
      id: "r",
      root: { type: "surveyInteraction" },
      qualifier: { operator: "haveCompleted" },
      value: {
        surveyScope: "specific",
        surveyIds: [VISIBLE],
        within: { amount: 30, unit: "days" },
        ...(hiddenSurveyCount ? { hiddenSurveyCount } : {}),
      },
    },
  });

  test("finds a locked rule at any depth, so Save as new segment can be turned off", () => {
    const nested = [{ id: "g", connector: null, resource: [rule(), { ...rule(1), id: "f2" }] }];
    expect(hasLockedSurveyInteractionRule(nested as never)).toBe(true);
  });

  test("is false for a tree without one, and for a half-built draft", () => {
    expect(hasLockedSurveyInteractionRule([rule()] as never)).toBe(false);
    expect(hasLockedSurveyInteractionRule([null, { id: "x" }] as never)).toBe(false);
  });
});
