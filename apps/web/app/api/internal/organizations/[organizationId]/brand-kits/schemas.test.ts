import { describe, expect, test } from "vitest";
import {
  STYLING_BRIGHTNESS_MAX,
  STYLING_NUMBER_MAX,
  STYLING_TEXT_MAX_LENGTH,
  WORKSPACE_LOGO_BG_COLOR_MAX_LENGTH,
} from "@/app/api/internal/workspaces/schemas";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import { ZBrandKitUpdateBody } from "./schemas";

// The theme and logo moved from the workspace PATCH to the kit PATCH (ADR-0067): the same bounds apply.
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
    expect(parse(build(max)).success).toBe(true);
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

describe("ZBrandKitUpdateBody email", () => {
  test("takes any field alone, and null to follow the survey style", () => {
    expect(parse({ email: { brand: "#0f766e" } }).success).toBe(true);
    expect(parse({ email: { brand: null, logo: null, footer: null } }).success).toBe(true);
    expect(parse({ email: null }).success).toBe(true);
    expect(
      parse({ email: { logo: { type: "custom", url: "/storage/clkit/public/logo.png" } } }).success
    ).toBe(true);
  });

  test("takes an email-safe font key, and null for the system font; never a font name or CSS", () => {
    expect(parse({ email: { font: "georgia" } }).success).toBe(true);
    expect(parse({ email: { font: null } }).success).toBe(true);
    expect(refusedAt({ email: { font: "Comic Sans MS" } })).toEqual(["email.font"]);
    expect(refusedAt({ email: { font: "Arial; color: red" } })).toEqual(["email.font"]);
  });

  test("takes the survey-email switch as a boolean, and null to turn it back on", () => {
    expect(parse({ email: { styleSurveyEmails: false } }).success).toBe(true);
    expect(parse({ email: { styleSurveyEmails: true } }).success).toBe(true);
    expect(parse({ email: { styleSurveyEmails: null } }).success).toBe(true);
    expect(refusedAt({ email: { styleSurveyEmails: "off" } })).toEqual(["email.styleSurveyEmails"]);
  });

  test.each([
    ["email", { email: { brandColor: "#000000" } }],
    ["email.logo", { email: { logo: { type: "none", url: "https://acme.com/logo.png" } } }],
  ])("rejects an unknown key in %s", (_where, body) => {
    expect(parse(body).success).toBe(false);
  });

  test.each([
    ["email.brand", { email: { brand: "teal" } }],
    ["email.logo.url", { email: { logo: { type: "custom", url: "javascript:alert(1)" } } }],
    ["email.logo.type", { email: { logo: { type: "formbricks" } } }],
  ])("refuses an invalid %s", (field, body) => {
    expect(refusedAt(body)?.join()).toContain(field.split(".").slice(0, 2).join("."));
  });

  test("takes the custom logo URL at 4096 characters and refuses one more", () => {
    const logo = (n: number) => ({ email: { logo: { type: "custom", url: `/storage/${text(n - 9)}` } } });
    expect(parse(logo(4096)).success).toBe(true);
    expect(refusedAt(logo(4097))).toContain("email.logo.url");
  });

  test("takes footer text of 2000 visible characters and refuses one more", () => {
    const footer = (n: number) => ({ email: { footer: `<p><b>${text(n)}</b></p>` } });
    expect(parse(footer(2000)).success).toBe(true);
    expect(refusedAt(footer(2001))).toEqual(["email.footer"]);
  });

  test("takes footer HTML of 10000 characters and refuses one more", () => {
    // Short visible text in long markup: only the HTML limit applies.
    const footer = (n: number) => ({
      email: { footer: `<p><a href="https://acme.com/${text(n - 40)}">x</a></p>` },
    });
    expect(footer(10000).email.footer).toHaveLength(10000);
    expect(parse(footer(10000)).success).toBe(true);
    expect(refusedAt(footer(10001))).toEqual(["email.footer"]);
  });

  test("bounds the footer HTML as it is stored, after sanitizing", () => {
    // A text `&` is stored escaped (`&amp;`): 2,007 characters sent become 10,007 stored.
    const ampersands = `<p>${"&".repeat(2000)}</p>`;
    expect(refusedAt({ email: { footer: ampersands } })).toEqual(["email.footer"]);
  });
});
