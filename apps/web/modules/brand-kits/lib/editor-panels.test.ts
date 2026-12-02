import { describe, expect, test } from "vitest";
import {
  INITIAL_OPEN_PANELS,
  getBackgroundSummary,
  getCardSummary,
  getContrastFieldPanel,
  getCustomCssSummary,
  getInheritedPanels,
  getStylingKeyPanel,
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

describe("survey editor panels inherited from the kit", () => {
  const kit = {
    brandColor: { light: "#d7000f" },
    roundness: 12,
    background: { bg: "#ffffff", bgType: "color" },
  };
  const defaults = { roundness: 8, cardBackgroundColor: { light: "#f8fafc" } };

  test("every panel is inherited while the survey has the kit's values", () => {
    const styling = { ...kit, brandColor: { light: "#d7000f", dark: null }, overwriteThemeStyling: true };
    expect([...getInheritedPanels(styling, kit, defaults)].sort()).toEqual([
      "background",
      "card",
      "colorsAndText",
      "logoAndImages",
    ]);
  });

  test("a changed value leaves only its own panel", () => {
    const styling = { ...kit, roundness: 4, buttonBgColor: { light: "#000000" } };
    expect([...getInheritedPanels(styling, kit, defaults)].sort()).toEqual(["background", "logoAndImages"]);
  });

  test("an unset value falls back to the defaults on both sides", () => {
    expect(
      getInheritedPanels({ ...kit, roundness: undefined }, { ...kit, roundness: 8 }, defaults)
    ).toContain("card");
  });

  test("a survey-only logo or a hidden logo is not inherited", () => {
    expect(
      getInheritedPanels({ ...kit, logo: { url: "https://x.test/l.png" } }, kit, defaults)
    ).not.toContain("logoAndImages");
    expect(getInheritedPanels({ ...kit, isLogoHidden: true }, kit, defaults)).not.toContain("logoAndImages");
  });

  test("maps styling keys to their panels", () => {
    expect(getStylingKeyPanel("elementHeadlineColor")).toBe("colorsAndText");
    expect(getStylingKeyPanel("inputBorderRadius")).toBe("colorsAndText");
    expect(getStylingKeyPanel("progressTrackHeight")).toBe("card");
    expect(getStylingKeyPanel("footerLinkColor")).toBe("background");
    expect(getStylingKeyPanel("overwriteThemeStyling")).toBeNull();
  });
});
