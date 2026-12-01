import { describe, expect, test } from "vitest";
import {
  INITIAL_OPEN_PANELS,
  getBackgroundSummary,
  getCardSummary,
  getContrastFieldPanel,
  getCustomCssSummary,
  withPanelsOpen,
} from "./editor-panels";

describe("kit editor panels", () => {
  test("Logo and images and Colors and text start open; Card, Background and Custom CSS start folded", () => {
    expect([...INITIAL_OPEN_PANELS].sort()).toEqual(["colorsAndText", "logoAndImages"]);
  });

  test("opens and closes panels without touching the others", () => {
    const opened = withPanelsOpen(INITIAL_OPEN_PANELS, ["card"], true);
    expect([...withPanelsOpen(opened, ["logoAndImages"], false)].sort()).toEqual(["card", "colorsAndText"]);
  });

  test("a folded Card shows its roundness and colors", () => {
    expect(
      getCardSummary({
        allowStyleOverwrite: true,
        roundness: 12,
        cardBackgroundColor: { light: "#ffffff" },
        cardBorderColor: { light: "#000000" },
      })
    ).toEqual({ roundness: 12, colors: ["#ffffff", "#000000"] });
    expect(getCardSummary({ allowStyleOverwrite: true })).toEqual({
      roundness: 8,
      colors: ["#f8f9fd", "#d2d9ef"],
    });
  });

  test("a folded Background shows its color, or what kind of background it is", () => {
    expect(
      getBackgroundSummary({ allowStyleOverwrite: true, background: { bgType: "color", bg: "#eee" } })
    ).toEqual({ kind: "color", color: "#eee" });
    expect(
      getBackgroundSummary({
        allowStyleOverwrite: true,
        background: { bgType: "image", bg: "/storage/a.png" },
      })
    ).toEqual({ kind: "image" });
    expect(getBackgroundSummary({ allowStyleOverwrite: true })).toEqual({ kind: "none" });
  });

  test("a folded Custom CSS says which appearances have CSS", () => {
    expect(getCustomCssSummary({ light: ".a{}", dark: "" })).toEqual(["light"]);
    expect(getCustomCssSummary({ light: " ", dark: ".b{}" })).toEqual(["dark"]);
    expect(getCustomCssSummary({ light: "", dark: "" })).toEqual([]);
  });

  test("a contrast warning opens the panel that holds its field", () => {
    expect(getContrastFieldPanel("elementDescriptionColor")).toBe("colorsAndText");
    expect(getContrastFieldPanel("brandColor")).toBe("colorsAndText");
    expect(getContrastFieldPanel("buttonTextColor")).toBe("colorsAndText");
    expect(getContrastFieldPanel("progressIndicatorBgColor")).toBe("card");
    expect(getContrastFieldPanel("footerLinkColor")).toBe("background");
  });
});
