import { describe, expect, test } from "vitest";
import {
  STYLING_BRIGHTNESS_MAX,
  STYLING_NUMBER_MAX,
  STYLING_TEXT_MAX_LENGTH,
  WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH,
} from "@/app/api/internal/workspaces/schemas";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import { ZBrandKitUpdateBody } from "./schemas";

// The theme and logo moved from the workspace PATCH to the kit PATCH (ADR-0065): the same bounds apply.
const parse = (body: unknown) => ZBrandKitUpdateBody.safeParse(body);
const text = (length: number) => "a".repeat(length);
const styling = (overrides: Record<string, unknown>) => ({ styling: { ...STYLE_DEFAULTS, ...overrides } });
const refusedAt = (body: unknown) => parse(body).error?.issues.map((issue) => issue.path.join("."));

describe("ZBrandKitUpdateBody", () => {
  test("accepts the theme form's whole styling, as Reset to default sends it", () => {
    expect(parse({ styling: STYLE_DEFAULTS }).success).toBe(true);
  });

  test.each([
    ["styling", { styling: { ...STYLE_DEFAULTS, brandColour: { light: "#000000" } } }],
    [
      "a styling color",
      { styling: { ...STYLE_DEFAULTS, brandColor: { light: "#000000", hover: "#111111" } } },
    ],
    [
      "the card arrangement",
      {
        styling: {
          ...STYLE_DEFAULTS,
          cardArrangement: { linkSurveys: "simple", appSurveys: "simple", x: 1 },
        },
      },
    ],
    ["the styling background", { styling: { ...STYLE_DEFAULTS, background: { bg: "#fff", opacity: 1 } } }],
    ["the styling logo", { styling: { ...STYLE_DEFAULTS, logo: { url: undefined, size: 1 } } }],
    ["the logo", { logo: { bgColor: "#ffffff", width: 10 } }],
  ])("rejects an unknown key in %s", (_where, body) => {
    expect(parse(body).success).toBe(false);
  });

  test.each([
    ["logo.url", 4096, (n: number) => ({ logo: { url: `/storage/${text(n - 9)}` } })],
    ["logo.bgColor", WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH, (n: number) => ({ logo: { bgColor: text(n) } })],
    ["styling.fontFamily", STYLING_TEXT_MAX_LENGTH, (n: number) => styling({ fontFamily: text(n) })],
    ["styling.inputShadow", STYLING_TEXT_MAX_LENGTH, (n: number) => styling({ inputShadow: text(n) })],
    ["styling.buttonHeight", STYLING_TEXT_MAX_LENGTH, (n: number) => styling({ buttonHeight: text(n) })],
    [
      "styling.background.bg",
      4096,
      (n: number) => styling({ background: { bg: text(n), bgType: "image", brightness: 100 } }),
    ],
    ["styling.logo.url", 4096, (n: number) => styling({ logo: { url: `/storage/${text(n - 9)}` } })],
    [
      "styling.logo.bgColor",
      WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH,
      (n: number) => styling({ logo: { bgColor: text(n) } }),
    ],
  ])("takes %s at %i characters and refuses one more", (field, max, build) => {
    expect(refusedAt(build(max))?.filter((path) => path === field) ?? []).toEqual([]);
    expect(refusedAt(build(max + 1))).toContain(field);
  });

  test.each([
    [
      "styling.buttonFontSize",
      -STYLING_NUMBER_MAX,
      STYLING_NUMBER_MAX,
      (n: number) => styling({ buttonFontSize: n }),
    ],
    ["styling.roundness", -STYLING_NUMBER_MAX, STYLING_NUMBER_MAX, (n: number) => styling({ roundness: n })],
    [
      "styling.background.brightness",
      0,
      STYLING_BRIGHTNESS_MAX,
      (n: number) => styling({ background: { bg: "#ffffff", bgType: "color", brightness: n } }),
    ],
  ])("takes %s from %i to %i and refuses either side", (field, min, max, build) => {
    expect(parse(build(min)).success).toBe(true);
    expect(parse(build(max)).success).toBe(true);
    expect(refusedAt(build(min - 1))).toEqual([field]);
    expect(refusedAt(build(max + 1))).toEqual([field]);
  });
});
