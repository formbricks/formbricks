import { describe, expect, test } from "vitest";
import { getWebhookSurveyNames, getWebhookSurveyOptions, mergePickedSurveyIds } from "./survey-options";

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

describe("getWebhookSurveyNames", () => {
  test("leaves restricted surveys out of an all-surveys webhook while the gate is on", () => {
    expect(getWebhookSurveyNames([], [open, restricted], true)).toEqual(["Open survey"]);
  });

  test("leaves out a survey whose visibility change is still in flight, as dispatch does", () => {
    const settlingToWorkspace = {
      id: "settling",
      name: "Settling survey",
      visibility: "workspace" as const,
      visibilityVersion: 2,
      visibilityProjectedVersion: 1,
    };
    expect(getWebhookSurveyNames([], [open, settlingToWorkspace], true)).toEqual(["Open survey"]);
  });

  test("lists every survey of an all-surveys webhook while the gate is off", () => {
    expect(getWebhookSurveyNames([], [open, restricted], false)).toEqual([
      "Open survey",
      "Restricted survey",
    ]);
  });

  test("lists a webhook's chosen surveys in its order, restricted ones included", () => {
    expect(getWebhookSurveyNames(["restricted", "open"], [open, restricted], true)).toEqual([
      "Restricted survey",
      "Open survey",
    ]);
  });

  test("skips a chosen survey the viewer cannot see", () => {
    expect(getWebhookSurveyNames(["hidden", "open"], [open], true)).toEqual(["Open survey"]);
  });
});
