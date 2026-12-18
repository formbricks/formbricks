/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import {
  SURVEY_FLOW_FIXTURE_IDS as ids,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import { usePreviewTestValues } from "./use-preview-test-values";

const describeStartRule = (rule: TSurveyBlockLogic) => `rule ${rule.id}`;

// The fixture's first rule before the first question: "If panel_id is not set → not for you".
const panelScreener = surveyFlowFixture.startLogic![0];

const renderTestValues = (survey: TSurvey = surveyFlowFixture) => {
  const jsSurvey = toJsWorkspaceStateSurvey(survey);
  return renderHook(() =>
    usePreviewTestValues({ survey, jsSurvey, languageCode: "default", describeStartRule })
  );
};

describe("usePreviewTestValues", () => {
  test("offers the survey's fields and the page address its rules read", () => {
    const { result } = renderTestValues();

    expect(result.current.testValueFields.map(({ key }) => key)).toContain(ids.hiddenFields.panelId);
    expect(result.current.testValueFields.at(-1)).toEqual({
      key: "url",
      dataType: "string",
      isPageUrl: true,
    });
  });

  test("explains a start screened out by a rule before the first question", () => {
    const { result } = renderTestValues();

    expect(result.current.startScreenOutSummary).toBe(`rule ${panelScreener.id}`);
  });

  test("Set test values opens the panel on the field the screening rule reads, once per click", () => {
    const { result } = renderTestValues();

    act(() => result.current.openTestValuesForScreenOut!());
    expect(result.current.testValuesOpenRequest).toEqual({ id: 1, fieldKey: ids.hiddenFields.panelId });

    act(() => result.current.openTestValuesForScreenOut!());
    expect(result.current.testValuesOpenRequest).toEqual({ id: 2, fieldKey: ids.hiddenFields.panelId });
  });

  test("runs with the values as hidden fields and the page address as the page", () => {
    const { result } = renderTestValues();
    const startKeyBefore = result.current.previewStartKey;

    act(() =>
      result.current.setTestValues({
        [ids.hiddenFields.panelId]: "4711",
        url: "  https://shop.example.test/preview  ",
        not_a_field: "ignored",
      })
    );

    expect(result.current.hiddenFieldsRecord).toEqual({ [ids.hiddenFields.panelId]: "4711" });
    expect(result.current.previewPageUrl).toBe("https://shop.example.test/preview");
    expect(result.current.previewStartKey).not.toBe(startKeyBefore);
    // With panel_id given, the screener no longer ends the preview.
    expect(result.current.startScreenOutSummary).toBeUndefined();
    expect(result.current.openTestValuesForScreenOut).toBeUndefined();
  });

  test("Clear drops the values and the preview starts over on the screen-out", () => {
    const { result } = renderTestValues();
    const emptyStartKey = result.current.previewStartKey;
    act(() => result.current.setTestValues({ [ids.hiddenFields.panelId]: "4711" }));

    act(() => result.current.clearTestValues());

    expect(result.current.testValues).toEqual({});
    expect(result.current.previewStartKey).toBe(emptyStartKey);
    expect(result.current.startScreenOutSummary).toBe(`rule ${panelScreener.id}`);
  });

  test("a rule reading the page address sees the Test value, not the editor's address", () => {
    const urlScreener: TSurveyBlockLogic = {
      id: "ruleurlscreener000000001",
      conditions: {
        id: "groupurlscreener00000001",
        connector: "and",
        conditions: [
          {
            id: "condurlscreener000000001",
            leftOperand: { type: "reserved", value: "url" },
            operator: "contains",
            rightOperand: { type: "static", value: "blocked" },
          },
        ],
      },
      actions: [{ id: "actionurlscreener0000001", objective: "jumpToBlock", target: ids.endings.notForYou }],
    };
    const { result } = renderTestValues({ ...surveyFlowFixture, startLogic: [urlScreener] });
    expect(result.current.startScreenOutSummary).toBeUndefined();

    act(() => result.current.setTestValues({ url: "https://shop.example.test/blocked" }));

    expect(result.current.startScreenOutSummary).toBe(`rule ${urlScreener.id}`);
  });

  test("a new start forgets that the preview followed a question", () => {
    const { result } = renderTestValues();
    act(() => result.current.setHasFollowedQuestion(true));
    expect(result.current.hasFollowedQuestion).toBe(true);

    act(() => result.current.setPreviewRun((run) => run + 1));

    expect(result.current.hasFollowedQuestion).toBe(false);
  });

  test("says nothing about a screen-out without a way to describe its rule", () => {
    const survey = surveyFlowFixture;
    const jsSurvey = toJsWorkspaceStateSurvey(survey);
    const { result } = renderHook(() => usePreviewTestValues({ survey, jsSurvey, languageCode: "default" }));

    expect(result.current.startScreenOutSummary).toBeUndefined();
    expect(result.current.openTestValuesForScreenOut).toBeTypeOf("function");
  });

  test("describes the rule with the survey it belongs to", () => {
    const describeRule = vi.fn(() => "described");
    const jsSurvey = toJsWorkspaceStateSurvey(surveyFlowFixture);
    renderHook(() =>
      usePreviewTestValues({
        survey: surveyFlowFixture,
        jsSurvey,
        languageCode: "default",
        describeStartRule: describeRule,
      })
    );

    expect(describeRule).toHaveBeenCalledWith(panelScreener, surveyFlowFixture);
  });
});
