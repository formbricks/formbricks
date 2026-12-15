import { describe, expect, test } from "vitest";
import { brandKitEditorPath, brandKitsSettingsPath } from "./routes";

describe("brand kit routes", () => {
  test("the kits page sits in the organization's settings", () => {
    expect(brandKitsSettingsPath("org-1")).toBe("/organizations/org-1/settings/brand-kits");
  });

  test("the editor sits outside the settings shell, with the kit id escaped", () => {
    expect(brandKitEditorPath("org-1", "kit/1")).toBe("/organizations/org-1/brand-kits/kit%2F1");
  });

  test("a link can open the editor on its Email tab", () => {
    expect(brandKitEditorPath("org-1", "kit/1", "email")).toBe(
      "/organizations/org-1/brand-kits/kit%2F1?tab=email"
    );
  });
});
