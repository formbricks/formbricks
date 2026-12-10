import { describe, expect, test } from "vitest";
import { getPreviewTypeAfterAppearanceChange, getStylingSurveyType } from "./editor-preview";

describe("getPreviewTypeAfterAppearanceChange", () => {
  test("Dark moves a link survey preview to the app survey, the only one that renders dark", () => {
    expect(getPreviewTypeAfterAppearanceChange("link", "dark")).toBe("app");
  });

  test("Dark leaves the link preview as it is: it has no dark version", () => {
    expect(getPreviewTypeAfterAppearanceChange("linkPreview", "dark")).toBe("linkPreview");
  });

  test("Light keeps whatever preview is shown", () => {
    expect(getPreviewTypeAfterAppearanceChange("app", "light")).toBe("app");
    expect(getPreviewTypeAfterAppearanceChange("linkPreview", "light")).toBe("linkPreview");
  });
});

describe("getStylingSurveyType", () => {
  test("while the link preview shows, the Card panel edits link survey settings", () => {
    expect(getStylingSurveyType("linkPreview")).toBe("link");
    expect(getStylingSurveyType("app")).toBe("app");
  });
});
