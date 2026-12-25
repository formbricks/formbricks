import { describe, expect, test } from "vitest";
import { DEFAULT_CREATIVE_STYLING } from "./creative";
import {
  CUSTOM_STYLE_PANELS,
  getInitialOpenPanels,
  getInvalidParamPanel,
  withPanelsOpen,
} from "./editor-panels";
import type { TCreativeStylingForm } from "./styling-form";

const button = (customStyles: boolean): TCreativeStylingForm => ({
  type: "feedbackButton",
  ...DEFAULT_CREATIVE_STYLING.feedbackButton,
  theme: { ...DEFAULT_CREATIVE_STYLING.feedbackButton.theme, customStyles },
});

describe("which panels are open", () => {
  test("on load only Colors opens, and only with custom styles on", () => {
    expect([...getInitialOpenPanels(button(true))]).toEqual(["colors"]);
    expect([...getInitialOpenPanels(button(false))]).toEqual([]);
  });

  test("a Pop-up's Layout, its width and backdrop, is open from the start", () => {
    expect([...getInitialOpenPanels({ type: "popup", theme: { customStyles: false } })]).toEqual(["layout"]);
  });

  test("opening and closing several at once leaves the others as they were", () => {
    const open = withPanelsOpen(new Set(["colors", "position"]), CUSTOM_STYLE_PANELS, false);
    expect([...open]).toEqual(["position"]);
    expect([...withPanelsOpen(open, ["schedule"], true)]).toEqual(["position", "schedule"]);
  });
});

describe("the panel for a field the server refused", () => {
  test.each([
    ["styling.position.desktop.offset", "position"],
    ["styling.theme.backgroundColor.dark", "colors"],
    ["styling.theme.borderColor", "colors"],
    ["styling.theme.customCss", "customCss"],
    ["styling.theme.fontSize.phone", "shapeAndSize"],
    ["styling.theme.borderRadius", "shapeAndSize"],
    ["styling.theme.pageFont", "shapeAndSize"],
    ["styling.theme.padding.phone", "shapeAndSize"],
    ["styling.width", "layout"],
    ["styling.overlayOpacity", "layout"],
    ["distribution.conditions.conditions[0].rightOperand", "showWhen"],
    ["distribution.displayPercentage", "showWhen"],
    ["schedule.endAt", "schedule"],
  ])("%s → %s", (name, panel) => {
    expect(getInvalidParamPanel(name)).toBe(panel);
  });

  test.each([
    "name",
    "content.label",
    "distribution.triggers",
    "styling.theme",
    "styling.theme.customStyles",
  ])("%s has no folding panel", (name) => {
    expect(getInvalidParamPanel(name)).toBeNull();
  });
});
