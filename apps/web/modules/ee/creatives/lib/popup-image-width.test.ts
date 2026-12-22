import { describe, expect, test } from "vitest";
import type { TCreativeEditorForm } from "./editor-form";
import { DEFAULT_POPUP_STYLING, type TPopupSection } from "./popup";
import { getPopupImageDrawnWidth } from "./popup-image-width";

const image = (width: "small" | "medium" | "full") =>
  ({ id: "image-1", type: "image", source: "upload", url: "/storage/x.png", alt: {}, width }) as const;

const form = (
  section: Partial<TPopupSection>,
  theme: Partial<(typeof DEFAULT_POPUP_STYLING)["theme"]> = {}
): TCreativeEditorForm =>
  ({
    styling: {
      type: "popup",
      ...DEFAULT_POPUP_STYLING,
      width: 400,
      theme: { ...DEFAULT_POPUP_STYLING.theme, ...theme },
    },
    content: {
      type: "popup",
      accessibleName: null,
      sections: [
        {
          id: "section-1",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items: [image("full")],
          ...section,
        },
      ],
    },
  }) as unknown as TCreativeEditorForm;

describe("getPopupImageDrawnWidth", () => {
  test("middle content is the dialog less the padding on both sides, the Image its share of that", () => {
    expect(getPopupImageDrawnWidth(form({}), "image-1")).toBe(352);
    expect(getPopupImageDrawnWidth(form({ items: [image("medium")] }), "image-1")).toBe(176);
  });

  test("left and right content is 60 % of the whole dialog, not of its inner width", () => {
    // 400 px, padding 24: the Image is drawn at 240 px, so a 230 px file is stretched.
    expect(getPopupImageDrawnWidth(form({ contentPosition: "left" }), "image-1")).toBe(240);
  });

  test("beside the survey, left content takes the inner width, but not on a photo", () => {
    const items = [
      image("full"),
      { id: "survey-1", type: "survey", surveyId: "s1" },
    ] as TPopupSection["items"];
    expect(getPopupImageDrawnWidth(form({ contentPosition: "left", items }), "image-1")).toBe(352);
    const onPhoto = form({ contentPosition: "left", items, background: { type: "photo", url: "/p.png" } });
    expect(getPopupImageDrawnWidth(onPhoto, "image-1")).toBe(240);
  });

  test("a content background's padding, the custom padding and a large corner radius narrow it", () => {
    const behindCard = form({ contentBackground: { light: "#ffffff" } });
    expect(getPopupImageDrawnWidth(behindCard, "image-1")).toBe(304);
    const custom = form({}, { customStyles: true, padding: { desktop: 10, phone: null }, borderRadius: 100 });
    // The corner inset (30 px at a 100 px radius) is larger than the 10 px padding, so it sets the margins.
    expect(getPopupImageDrawnWidth(custom, "image-1")).toBe(340);
  });

  test("takes the resolved frame radius, which falls back to the kit's roundness", () => {
    // A kit radius of 100 with custom styles off: its 30 px corner inset beats the 24 px padding.
    expect(getPopupImageDrawnWidth(form({}), "image-1", 100)).toBe(340);
    expect(getPopupImageDrawnWidth(form({}, { customStyles: true }), "image-1", 100)).toBe(340);
  });

  test("is null for an item that isn't an Image of the Pop-up", () => {
    expect(getPopupImageDrawnWidth(form({}), "missing")).toBeNull();
  });
});
