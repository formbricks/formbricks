import { describe, expect, test } from "vitest";
import { brandKitKeys } from "./query";

describe("brandKitKeys", () => {
  test("every key sits under the brand kits root, so invalidating it reaches them all", () => {
    expect(brandKitKeys.survey("survey-1")).toEqual(["brandKits", "survey", "survey-1"]);
    expect(brandKitKeys.previewCss("ws-1", "kit-1")).toEqual(["brandKits", "previewCss", "ws-1", "kit-1"]);
  });

  test("a workspace's picker list sits under the workspace lists, so one invalidation reaches every workspace", () => {
    expect(brandKitKeys.workspaceList("ws-1").slice(0, 2)).toEqual(brandKitKeys.workspaceLists());
  });
});
