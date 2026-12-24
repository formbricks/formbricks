import { describe, expect, test } from "vitest";
import { getDistributionEditorBackPath, getDistributionOpenPath } from "./paths";

const list = "/workspaces/ws/surveys/survey/distributions";
const distribution = (status: "draft" | "active" | "paused" | "archived") => ({
  surveyId: "survey",
  id: "dist",
  status,
});

describe("getDistributionOpenPath", () => {
  test("a draft opens in its editor, any other distribution on its page", () => {
    expect(getDistributionOpenPath("ws", distribution("draft"))).toBe(`${list}/dist/edit`);
    for (const status of ["active", "paused", "archived"] as const) {
      expect(getDistributionOpenPath("ws", distribution(status))).toBe(`${list}/dist`);
    }
  });
});

describe("getDistributionEditorBackPath", () => {
  test("a draft's editor leads back to the list, any other to the distribution's page", () => {
    expect(getDistributionEditorBackPath("ws", distribution("draft"))).toBe(list);
    for (const status of ["active", "paused", "archived"] as const) {
      expect(getDistributionEditorBackPath("ws", distribution(status))).toBe(`${list}/dist`);
    }
  });
});
