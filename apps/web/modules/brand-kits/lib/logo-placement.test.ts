import { describe, expect, test } from "vitest";
import {
  getLinkSurveyLogoLayout,
  getLogoOverlayClassName,
  getLogoRowClassName,
  getPreviewLogoClassName,
  getSurveyCardLogo,
} from "./logo-placement";

describe("getLogoOverlayClassName", () => {
  test("keeps top left exactly where the link page always put the logo", () => {
    expect(getLogoOverlayClassName("start", "ltr")).toBe("top-3 left-3 md:top-7 md:left-7");
    expect(getLogoOverlayClassName("start", "auto")).toBe("top-3 left-3 md:top-7 md:left-7");
    expect(getLogoOverlayClassName("start", "rtl")).toBe("top-3 right-3 md:top-7 md:right-7");
  });

  test("puts top right in the other corner, mirrored for right-to-left surveys", () => {
    expect(getLogoOverlayClassName("end", "ltr")).toBe("top-3 right-3 md:top-7 md:right-7");
    expect(getLogoOverlayClassName("end", "rtl")).toBe("top-3 left-3 md:top-7 md:left-7");
  });

  test("centers top center on the top edge", () => {
    expect(getLogoOverlayClassName("center", "ltr")).toBe("top-3 left-1/2 -translate-x-1/2 md:top-7");
    expect(getLogoOverlayClassName("center", "rtl")).toBe("top-3 left-1/2 -translate-x-1/2 md:top-7");
  });
});

describe("getSurveyCardLogo", () => {
  const kitLogo = { url: "https://cdn.example.com/kit.png", bgColor: "#ffffff" };
  const surveyLogo = { url: "https://cdn.example.com/survey.png" };

  test("hands the card the kit logo when the kit puts it on the card", () => {
    expect(
      getSurveyCardLogo({ placement: "card", styling: {}, kitLogo, isCardless: false, alt: "Company logo" })
    ).toEqual({ url: "https://cdn.example.com/kit.png", bgColor: "#ffffff", alt: "Company logo" });
  });

  test("hands the card a logo set by the survey's own styling, at the kit's placement", () => {
    expect(
      getSurveyCardLogo({
        placement: "card",
        styling: { logo: surveyLogo },
        kitLogo,
        isCardless: false,
        alt: "Company logo",
      })
    ).toEqual({ url: "https://cdn.example.com/survey.png", bgColor: undefined, alt: "Company logo" });
  });

  test("hands the card nothing for a top placement, a hidden or missing logo, or a cardless survey", () => {
    const base = { styling: {}, kitLogo, isCardless: false, alt: "Company logo" };
    expect(getSurveyCardLogo({ ...base, placement: "topLeft" })).toBeNull();
    expect(getSurveyCardLogo({ ...base, placement: "card", styling: { isLogoHidden: true } })).toBeNull();
    expect(getSurveyCardLogo({ ...base, placement: "card", kitLogo: null })).toBeNull();
    expect(getSurveyCardLogo({ ...base, placement: "card", isCardless: true })).toBeNull();
  });
});

describe("getPreviewLogoClassName", () => {
  test("keeps top left where the editor previews always showed the logo", () => {
    expect(getPreviewLogoClassName("start")).toBe("top-5 left-5");
  });

  test("moves the preview logo to the middle or the other corner", () => {
    expect(getPreviewLogoClassName("center")).toBe("top-5 left-1/2 -translate-x-1/2");
    expect(getPreviewLogoClassName("end")).toBe("top-5 right-5");
  });
});

describe("getLogoRowClassName", () => {
  test("aligns a cardless survey's logo row with the placement", () => {
    expect(getLogoRowClassName("start")).toBe("flex justify-start");
    expect(getLogoRowClassName("center")).toBe("flex justify-center");
    expect(getLogoRowClassName("end")).toBe("flex justify-end");
  });
});

describe("getLinkSurveyLogoLayout", () => {
  test("puts the three top placements on the page, at the start, middle or end of the top edge", () => {
    expect(getLinkSurveyLogoLayout("topLeft", { isCardless: false })).toEqual({
      onCard: false,
      align: "start",
    });
    expect(getLinkSurveyLogoLayout("topCenter", { isCardless: false })).toEqual({
      onCard: false,
      align: "center",
    });
    expect(getLinkSurveyLogoLayout("topRight", { isCardless: false })).toEqual({
      onCard: false,
      align: "end",
    });
  });

  test("puts the card placement on the survey card", () => {
    expect(getLinkSurveyLogoLayout("card", { isCardless: false })).toEqual({ onCard: true, align: "start" });
  });

  test("keeps a cardless survey's logo above its content, aligned like the top placements", () => {
    expect(getLinkSurveyLogoLayout("topCenter", { isCardless: true })).toEqual({
      onCard: false,
      align: "center",
    });
    // A cardless survey has no card: the logo stays where top left puts it.
    expect(getLinkSurveyLogoLayout("card", { isCardless: true })).toEqual({ onCard: false, align: "start" });
  });

  test("falls back to top left for a missing placement", () => {
    expect(getLinkSurveyLogoLayout(undefined, { isCardless: false })).toEqual({
      onCard: false,
      align: "start",
    });
  });
});
