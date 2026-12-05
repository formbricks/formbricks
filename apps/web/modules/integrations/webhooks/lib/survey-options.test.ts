import { describe, expect, test } from "vitest";
import { getWebhookSurveyOptions, mergePickedSurveyIds, summarizeWebhookSurveys } from "./survey-options";

const open = { id: "open", name: "Open survey", visibility: "workspace" as const };
const restricted = { id: "restricted", name: "Restricted survey", visibility: "restricted" as const };

describe("getWebhookSurveyOptions", () => {
  test("lists every survey as a selectable option while the gate is off", () => {
    expect(getWebhookSurveyOptions([open, restricted], false, "Restricted")).toEqual([
      { value: "open", label: "Open survey" },
      { value: "restricted", label: "Restricted survey" },
    ]);
  });

  test("disables and marks a restricted survey while the gate is on", () => {
    expect(getWebhookSurveyOptions([open, restricted], true, "Restricted")).toEqual([
      { value: "open", label: "Open survey" },
      { value: "restricted", label: "Restricted survey", description: "Restricted", disabled: true },
    ]);
  });

  test("keeps an already attached restricted survey selectable so it can be removed", () => {
    expect(getWebhookSurveyOptions([restricted], true, "Restricted", ["restricted"])).toEqual([
      { value: "restricted", label: "Restricted survey" },
    ]);
  });
});

describe("mergePickedSurveyIds", () => {
  test("replaces the listed surveys with the picked ones", () => {
    expect(mergePickedSurveyIds(["a", "b"], ["b", "c"], ["a", "b", "c"])).toEqual(["b", "c"]);
  });

  test("keeps attached surveys the picker does not list", () => {
    expect(mergePickedSurveyIds(["hidden", "a"], [], ["a", "b"])).toEqual(["hidden"]);
  });
});

describe("summarizeWebhookSurveys", () => {
  test("summarises an all-surveys webhook by its label, naming no survey, restricted or not", () => {
    expect(summarizeWebhookSurveys([], [open, restricted], true)).toEqual({
      kind: "all",
      skipsRestricted: true,
    });
  });

  test("says an all-surveys webhook skips restricted surveys only while they are enforced", () => {
    expect(summarizeWebhookSurveys([], [open, restricted], false)).toEqual({
      kind: "all",
      skipsRestricted: false,
    });
  });

  test("names a webhook's chosen surveys in its order, restricted ones included", () => {
    expect(summarizeWebhookSurveys(["restricted", "open"], [open, restricted], true)).toEqual({
      kind: "chosen",
      names: ["Restricted survey", "Open survey"],
    });
  });

  test("leaves out a chosen survey the viewer cannot see", () => {
    expect(summarizeWebhookSurveys(["hidden", "open"], [open], true)).toEqual({
      kind: "chosen",
      names: ["Open survey"],
    });
  });
});
