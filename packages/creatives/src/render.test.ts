import { PHONE, buttonRule, mockOnClick, shadowOf, styleText } from "./__mocks__/render-setup";
import { describe, expect, test } from "vitest";
import { render } from "./render";
import { DEFAULT_CREATIVE_STYLE } from "./style";
import type { TCreativeStyle, TFeedbackButtonView } from "./types";

const feedbackButton = (overrides: Partial<TFeedbackButtonView> = {}): TFeedbackButtonView => ({
  id: "creative-1",
  type: "feedbackButton",
  label: "Feedback",
  icon: null,
  position: { desktop: { edge: "right", offset: 30 }, phone: null },
  style: DEFAULT_CREATIVE_STYLE,
  destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" },
  ...overrides,
});
const DARK = ".fb-creative-button[data-appearance=dark]";
const ICON = ".fb-creative-button-icon";
const AREA = ".fb-creative-button-area";
const BEFORE = `${AREA}:before`;
const AFTER = `${AREA}:after`;
const TOP = "var(--fb-creative-top,0px)";
const BOTTOM = "var(--fb-creative-bottom,0px)";

/** A look whose every value is distinct, so each assertion can only pass on the right field. */
const STYLE: TCreativeStyle = {
  element: {
    light: { backgroundColor: "#0b5394", textColor: "#ffffff", borderColor: "#000000" },
    dark: { backgroundColor: "#93c5fd", textColor: "#0f172a", borderColor: null },
    desktop: { fontSize: 15, paddingX: 20, paddingY: 10 },
    phone: { fontSize: 13, paddingX: 12, paddingY: 6 },
    borderRadius: 4,
    fontWeight: 600,
  },
  button: null,
  pageFont: false,
  customCss: null,
};

describe("render", () => {
  test("draws a feedback button into its own shadow root on the page", () => {
    const host = render(feedbackButton(), { onClick: mockOnClick() });

    expect(host.isConnected).toBe(true);
    expect(host.getAttribute("data-formbricks-creative")).toBe("creative-1");
    const button = shadowOf(host).querySelector("button");
    expect(button?.textContent).toBe("Feedback");
    expect(button?.type).toBe("button");
    expect(button?.classList.contains("fb-creative-button")).toBe(true);
  });

  test("starts the shadow root from a full reset so the page's styles don't reach in", () => {
    const host = render(feedbackButton(), { onClick: mockOnClick() });

    expect(styleText(host)).toMatch(/^:host\s*\{\s*all:\s*initial;?\s*\}/);
  });

  test("sizes everything in px, never in units that follow the host page's root font", () => {
    const host = render(feedbackButton(), { onClick: mockOnClick() });

    expect(styleText(host)).not.toMatch(/\d(r?em|vw|vh)\b/);
    expect(buttonRule(host).fontSize).toBe("14px");
  });

  test("opens its Destination when pressed", () => {
    const onClick = mockOnClick();
    const host = render(feedbackButton(), { onClick });

    shadowOf(host).querySelector("button")?.click();

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("is reachable and visibly focused from the keyboard", () => {
    const host = render(feedbackButton(), { onClick: mockOnClick() });
    const button = shadowOf(host).querySelector("button");

    button?.focus();

    expect(shadowOf(host).activeElement).toBe(button);
    expect(styleText(host)).toContain(".fb-creative-button:focus-visible");
  });

  test("carries the page's CSP nonce on its style element", () => {
    const host = render(feedbackButton(), { onClick: mockOnClick(), nonce: "abc123" });

    expect(shadowOf(host).querySelector("style")?.getAttribute("nonce")).toBe("abc123");
  });

  /**
   * Its place: the offset puts the button's centre that far along its edge, and near
   * either end the button stops at the end of the edge, so it stays fully on screen. jsdom lays nothing
   * out, so these read the flex area the button sits in, along the whole free edge, and the two spacers
   * around it. Both spacers grow equally; the one that starts from `|2 × offset − 100|` % of the edge
   * puts the button's centre at the offset (at 30 %: 0 + g before it, 40 % + g after it, so its centre
   * is at 30 %), and is the only one that can shrink, so a button that doesn't fit stops at that end.
   */
  describe("position", () => {
    const placedAt = (
      edge: "left" | "right" | "bottom",
      offset: number
    ): { area: CSSStyleDeclaration; spacers: string[] } => {
      const host = render(feedbackButton({ position: { desktop: { edge, offset }, phone: null } }), {
        onClick: mockOnClick(),
      });
      return {
        area: buttonRule(host, undefined, AREA),
        spacers: [
          buttonRule(host, undefined, BEFORE).flexBasis,
          buttonRule(host, undefined, AFTER).flexBasis,
        ],
      };
    };

    test("is centred on its edge at 50 %, along the part of the edge Overlay banners leave free", () => {
      const { area, spacers } = placedAt("right", 50);

      expect(area.position).toBe("fixed");
      expect(area.right).toBe("0px");
      expect(area.left).toBe("auto");
      // From below the top Overlay banners (`--fb-creative-top`) to above the bottom ones.
      expect(area.top).toBe(TOP);
      expect(area.bottom).toBe(BOTTOM);
      expect(area.display).toBe("flex");
      expect(area.flexDirection).toBe("column");
      expect(spacers).toEqual(["0%", "0%"]);
    });

    test("puts its centre at its offset along the edge", () => {
      expect(placedAt("left", 30).spacers).toEqual(["0%", "40%"]);
      expect(placedAt("right", 80).spacers).toEqual(["60%", "0%"]);
    });

    test("stays fully on screen at 0 % and 100 %: its ends sit at the ends of the edge", () => {
      // All the room is after it at 0 % and before it at 100 %; a full-length spacer can only shrink.
      expect(placedAt("right", 0).spacers).toEqual(["0%", "100%"]);
      expect(placedAt("right", 100).spacers).toEqual(["100%", "0%"]);
    });

    test("spacers grow equally and take the room the button leaves", () => {
      const host = render(feedbackButton(), { onClick: mockOnClick() });

      for (const spacer of [BEFORE, AFTER]) {
        expect(buttonRule(host, undefined, spacer).content).toBe('""');
        expect(buttonRule(host, undefined, spacer).flexGrow).toBe("1");
      }
    });

    test("on the bottom edge, centres along it from the left, above the bottom Overlay banners", () => {
      const { area, spacers } = placedAt("bottom", 20);

      expect(area.top).toBe("auto");
      expect(area.bottom).toBe(BOTTOM);
      expect([area.left, area.right]).toEqual(["0px", "0px"]);
      expect(area.flexDirection).toBe("row");
      expect(spacers).toEqual(["0%", "60%"]);
    });

    test("leaves the page around the button clickable", () => {
      expect(placedAt("right", 50).area.pointerEvents).toBe("none");
      // The button gets clicks back from its reset (`pointer-events` is initially `auto`).
      expect(styleText(render(feedbackButton(), { onClick: mockOnClick() }))).toMatch(
        /\.fb-creative-button\{all:initial;/
      );
    });

    test("moves to its phone position below 768 px", () => {
      const host = render(
        feedbackButton({
          position: { desktop: { edge: "right", offset: 30 }, phone: { edge: "bottom", offset: 80 } },
        }),
        { onClick: mockOnClick() }
      );
      const phone = buttonRule(host, PHONE, AREA);

      // Along the bottom edge above the bottom Overlay banners, centred on 80 % of the width.
      expect(phone.bottom).toBe(BOTTOM);
      expect(phone.top).toBe("auto");
      expect([phone.left, phone.right, phone.flexDirection]).toEqual(["0px", "0px", "row"]);
      expect(buttonRule(host, PHONE, BEFORE).flexBasis).toBe("60%");
    });
  });

  test("keeps its desktop position on phones when it has no phone position", () => {
    const host = render(feedbackButton(), { onClick: mockOnClick() });

    expect(styleText(host)).not.toContain("@media");
  });

  describe("look (ENG-3998)", () => {
    test("draws the computed light look", () => {
      const rule = buttonRule(render(feedbackButton({ style: STYLE }), { onClick: mockOnClick() }));

      expect(rule.color).toBe("rgb(255, 255, 255)");
      expect(rule.background).toBe("rgb(11, 83, 148)");
      expect(rule.border).toBe("1px solid rgb(0, 0, 0)");
      expect(rule.fontSize).toBe("15px");
      expect(rule.fontWeight).toBe("600");
      expect(rule.padding).toBe("20px 10px");
    });

    test("switches to the dark colours when the visitor's appearance is dark", () => {
      const host = render(feedbackButton({ style: STYLE }), { onClick: mockOnClick(), appearance: "dark" });
      const dark = buttonRule(host, undefined, DARK);

      expect(shadowOf(host).querySelector("button")?.getAttribute("data-appearance")).toBe("dark");
      expect(dark.background).toBe("rgb(147, 197, 253)");
      expect(dark.color).toBe("rgb(15, 23, 42)");
      expect(dark.border).toMatch(/^0|none/);
    });

    test("stays light by default", () => {
      const host = render(feedbackButton({ style: STYLE }), { onClick: mockOnClick() });

      expect(shadowOf(host).querySelector("button")?.getAttribute("data-appearance")).toBe("light");
    });

    test("uses its phone size below 768 px", () => {
      const phone = buttonRule(render(feedbackButton({ style: STYLE }), { onClick: mockOnClick() }), PHONE);

      expect(phone.fontSize).toBe("13px");
      expect(phone.padding).toBe("12px 6px");
    });

    test("a preview can force the phone look, with no media query", () => {
      const host = render(
        feedbackButton({
          style: STYLE,
          position: { desktop: { edge: "right", offset: 30 }, phone: { edge: "bottom", offset: 80 } },
        }),
        { onClick: mockOnClick(), device: "phone" }
      );
      const rule = buttonRule(host);

      expect(styleText(host)).not.toContain("@media");
      expect(rule.fontSize).toBe("13px");
      // Centred on 80 % of the bottom edge.
      expect(buttonRule(host, undefined, AREA).flexDirection).toBe("row");
      expect(buttonRule(host, undefined, BEFORE).flexBasis).toBe("60%");
    });

    test("renders in the survey font unless Page font is on", () => {
      const host = render(feedbackButton({ style: STYLE }), { onClick: mockOnClick() });

      expect(buttonRule(host).fontFamily).toContain("Inter");
      expect(styleText(host)).not.toContain("font-family:inherit");
    });

    test("inherits the host page's font with Page font on", () => {
      const host = render(feedbackButton({ style: { ...STYLE, pageFont: true } }), {
        onClick: mockOnClick(),
      });

      expect(styleText(host)).toMatch(/^:host\{all:initial;font-family:inherit\}/);
      expect(buttonRule(host).fontFamily).toBe("inherit");
    });

    test("applies its own CSS last, with dark rules ordered to win over light ones", () => {
      const customCss = {
        light: "@layer fb-survey{.fb-creative-button{letter-spacing:1px!important}}",
        dark: "@layer fb-survey-dark{.fb-creative-button[data-appearance=dark]{color:#fff!important}}",
      };
      const text = styleText(
        render(feedbackButton({ style: { ...STYLE, customCss } }), { onClick: mockOnClick() })
      );

      expect(text.endsWith(`@layer fb-survey-dark,fb-survey;${customCss.light}${customCss.dark}`)).toBe(true);
    });
  });

  test("renders into the given root", () => {
    const root = document.createElement("section");
    document.body.append(root);

    const host = render(feedbackButton(), { onClick: mockOnClick(), root });

    expect(host.parentElement).toBe(root);
  });

  describe("final look (ENG-3578)", () => {
    test("is one real button in the page's tab order, named by its label, with no close control", () => {
      const host = render(feedbackButton({ icon: "sparkles" }), { onClick: mockOnClick() });
      const controls = shadowOf(host).querySelectorAll("button, a, [tabindex], [role=button]");
      const button = shadowOf(host).querySelector("button");

      expect(controls).toHaveLength(1);
      expect(button?.tabIndex).toBe(0);
      expect(button?.disabled).toBe(false);
      expect(button?.hasAttribute("aria-label")).toBe(false);
      expect(button?.textContent).toBe("Feedback");
      expect(host.hasAttribute("inert") || host.hasAttribute("aria-hidden")).toBe(false);
    });

    test("draws its icon before the label, hidden from screen readers so the label alone names it", () => {
      const host = render(feedbackButton({ icon: "megaphone" }), { onClick: mockOnClick() });
      const button = shadowOf(host).querySelector("button");
      const icon = button?.firstElementChild;

      expect(icon?.tagName.toLowerCase()).toBe("svg");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      // Drawn in the label's colour, so it follows the light and dark palettes and the author's CSS.
      expect(icon?.getAttribute("stroke")).toBe("currentColor");
      expect(button?.textContent).toBe("Feedback");
    });

    test("draws every icon of the editor's set, and none without one", () => {
      for (const icon of ["messageSquare", "messageCircle", "megaphone", "sparkles"] as const) {
        const host = render(feedbackButton({ icon }), { onClick: mockOnClick() });
        expect(shadowOf(host).querySelector("svg path")?.getAttribute("d")).toMatch(/^M/);
      }

      const plain = render(feedbackButton({ icon: null }), { onClick: mockOnClick() });
      expect(shadowOf(plain).querySelector("svg")).toBeNull();
    });

    test("sizes its icon from the label's font size on each device, as the survey button does", () => {
      // The survey button draws a 16 px icon 8 px from a 14 px label.
      const element = {
        ...STYLE.element,
        desktop: { ...STYLE.element.desktop, fontSize: 14 },
        phone: { ...STYLE.element.phone, fontSize: 21 },
      };
      const host = render(feedbackButton({ icon: "megaphone", style: { ...STYLE, element } }), {
        onClick: mockOnClick(),
      });

      expect(buttonRule(host).display).toBe("flex");
      expect(buttonRule(host).alignItems).toBe("center");
      expect(buttonRule(host).gap).toBe("8px");
      expect(buttonRule(host, undefined, ICON).width).toBe("16px");
      expect(buttonRule(host, undefined, ICON).height).toBe("16px");
      expect(buttonRule(host, PHONE).gap).toBe("12px");
      expect(buttonRule(host, PHONE, ICON).width).toBe("24px");
    });

    test("reads bottom to top on a side edge, its icon turned with the label, and level on the bottom edge", () => {
      const host = render(
        feedbackButton({
          icon: "megaphone",
          position: { desktop: { edge: "left", offset: 60 }, phone: { edge: "bottom", offset: 50 } },
        }),
        { onClick: mockOnClick() }
      );

      expect(buttonRule(host).writingMode).toBe("vertical-rl");
      expect(buttonRule(host).transform).toBe("rotate(180deg)");
      // Upright glyphs turn a quarter clockwise in vertical text; the icon turns with them.
      expect(buttonRule(host, undefined, ICON).transform).toBe("rotate(90deg)");
      expect(buttonRule(host, PHONE).writingMode).toBe("horizontal-tb");
      expect(buttonRule(host, PHONE).transform).toBe("none");
      expect(buttonRule(host, PHONE, ICON).transform).toBe("none");
    });

    test("shows a focus ring in two of its own colours, so one of them stands out on any page", () => {
      const host = render(feedbackButton({ style: STYLE }), { onClick: mockOnClick() });
      const focused = buttonRule(host, undefined, ".fb-creative-button:focus-visible");
      const darkFocused = buttonRule(
        host,
        undefined,
        ".fb-creative-button[data-appearance=dark]:focus-visible"
      );

      // The label colour hugs the button, its background colour rings that.
      expect(focused.boxShadow).toBe("0 0 0 2px #ffffff,0 0 0 4px #0b5394");
      expect(darkFocused.boxShadow).toBe("0 0 0 2px #0f172a,0 0 0 4px #93c5fd");
      // Shadows drop in forced-colors mode, where the transparent outline takes the system colour.
      expect(focused.outline).toBe("2px solid transparent");
    });

    test("fades a little on hover, like the survey button, and a little more while pressed", () => {
      const host = render(feedbackButton(), { onClick: mockOnClick() });

      expect(buttonRule(host, undefined, ".fb-creative-button:hover").opacity).toBe("0.9");
      expect(buttonRule(host, undefined, ".fb-creative-button:active").opacity).toBe("0.8");
    });
  });
});
