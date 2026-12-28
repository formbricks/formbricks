import { PHONE, buttonRule, mockOnClick, shadowOf, styleText } from "./__mocks__/render-setup";
import { describe, expect, test, vi } from "vitest";
import { type TRenderOptions, render } from "./render";
import { DEFAULT_CREATIVE_STYLE } from "./style";
import type { TBannerView, TCreativeStyle } from "./types";

const banner = (overrides: Partial<TBannerView> = {}): TBannerView => ({
  id: "banner-1",
  type: "banner",
  message: [{ text: "Scheduled maintenance tonight." }],
  buttonLabel: null,
  dismissible: false,
  accessibleName: null,
  position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
  style: { ...DEFAULT_CREATIVE_STYLE, button: DEFAULT_CREATIVE_STYLE.element },
  destination: null,
  ...overrides,
});

const barOf = (host: HTMLElement): HTMLElement => {
  const bar = shadowOf(host).querySelector<HTMLElement>(".fb-creative-banner");
  if (!bar) throw new Error("expected a .fb-creative-banner");
  return bar;
};

describe("render a banner (ENG-3576)", () => {
  test("draws a region named Site notice at the top of the page, before the page's own content", () => {
    const pageContent = document.createElement("header");
    document.body.append(pageContent);

    const host = render(banner(), { onClick: mockOnClick() });

    expect(document.body.firstElementChild).toBe(host);
    expect(host.getAttribute("data-formbricks-creative")).toBe("banner-1");
    const bar = barOf(host);
    expect(bar.getAttribute("role")).toBe("region");
    expect(bar.getAttribute("aria-label")).toBe("Site notice");
    expect(bar.textContent).toBe("Scheduled maintenance tonight.");
  });

  test("announces the author's Accessible name instead of the default", () => {
    const host = render(banner({ accessibleName: "Open Enrollment" }), { onClick: mockOnClick() });

    expect(barOf(host).getAttribute("aria-label")).toBe("Open Enrollment");
  });

  test("goes into the site's banner slot when the page has one", () => {
    const header = document.createElement("header");
    const slot = document.createElement("div");
    slot.setAttribute("data-formbricks-slot", "banner-top");
    header.append(slot);
    document.body.append(header);

    const host = render(banner(), { onClick: mockOnClick() });

    expect(host.parentElement).toBe(slot);
  });

  test("goes at the start of the given root, as a preview frame passes it", () => {
    const root = document.createElement("div");
    root.append(document.createElement("main"));
    document.body.append(root);

    const host = render(banner(), { onClick: mockOnClick(), root });

    expect(root.firstElementChild).toBe(host);
  });

  test("draws its text runs with their formatting and links, never as markup", () => {
    const host = render(
      banner({
        message: [
          { text: "Open Enrollment ", bold: true },
          { text: "ends ", italic: true },
          { text: "Dec 15", underline: true },
          { text: ". " },
          { text: "See ", href: "/open-enrollment" },
          { text: "plans", href: "/open-enrollment", bold: true },
          { text: "\n<img src=x onerror=alert(1)>" },
        ],
      }),
      { onClick: mockOnClick() }
    );
    const bar = barOf(host);

    expect(bar.querySelector("strong")?.textContent).toBe("Open Enrollment ");
    expect(bar.querySelector("em")?.textContent).toBe("ends ");
    expect(bar.querySelector("u")?.textContent).toBe("Dec 15");
    const links = bar.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/open-enrollment");
    expect(links[0].textContent).toBe("See plans");
    expect(links[0].querySelector("strong")?.textContent).toBe("plans");
    expect(bar.querySelector("img")).toBeNull();
    expect(bar.textContent).toContain("\n<img src=x onerror=alert(1)>");
  });

  test("keeps a link with a scheme it doesn't allow as plain text", () => {
    const host = render(banner({ message: [{ text: "Click me", href: "javascript:alert(1)" }] }), {
      onClick: mockOnClick(),
    });

    expect(barOf(host).querySelector("a")).toBeNull();
    expect(barOf(host).textContent).toBe("Click me");
  });

  test("opens its Destination from its button", () => {
    const onClick = mockOnClick();
    const host = render(
      banner({
        buttonLabel: "Continue",
        destination: { type: "survey", surveyId: "survey-1", opensAs: "popup" },
      }),
      { onClick }
    );
    const button = barOf(host).querySelector("button");

    expect(button?.textContent).toBe("Continue");
    expect(button?.type).toBe("button");
    button?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("is a notice only without a button, and has no dismiss unless the author allows it", () => {
    const host = render(banner(), { onClick: mockOnClick() });

    expect(barOf(host).querySelector("button")).toBeNull();
  });

  test("offers a Dismiss control when dismissible, and leaves closing to the caller", () => {
    const onClick = mockOnClick();
    const onDismiss = vi.fn<NonNullable<TRenderOptions["onDismiss"]>>();
    const host = render(banner({ dismissible: true }), { onClick, onDismiss });
    const dismiss = barOf(host).querySelector("button");

    expect(dismiss?.getAttribute("aria-label")).toBe("Dismiss");
    expect(dismiss?.type).toBe("button");
    dismiss?.click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
    expect(host.isConnected).toBe(true);
  });

  test("names the Dismiss control in the visitor's language when the view carries one", () => {
    const host = render(banner({ dismissible: true, dismissLabel: "Schließen" }), { onClick: mockOnClick() });

    expect(barOf(host).querySelector("button")?.getAttribute("aria-label")).toBe("Schließen");
  });

  test("never takes the focus from where the visitor is", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();

    render(
      banner({
        buttonLabel: "Continue",
        dismissible: true,
        destination: { type: "link", url: "https://example.com" },
      }),
      {
        onClick: mockOnClick(),
      }
    );

    expect(document.activeElement).toBe(input);
  });

  describe("layout", () => {
    const BAR = ".fb-creative-banner";

    test("In page sits in the page flow, full width, from a full reset", () => {
      const host = render(banner(), { onClick: mockOnClick() });
      const bar = buttonRule(host, undefined, BAR);

      expect(styleText(host)).toMatch(/^:host\{all:initial;display:block\}/);
      expect(bar.position).toBe("relative");
      expect(bar.display).toBe("flex");
    });

    test("In page starts below the top Overlay banners, so at the top of the page both show", () => {
      const bar = buttonRule(render(banner(), { onClick: mockOnClick() }), undefined, BAR);

      // The space the top Overlays take (`--fb-creative-top`), set by the SDK on the first In page banner.
      expect(bar.marginTop).toBe("var(--fb-creative-top,0px)");
    });

    test("Overlay at the top stays fixed at the top, below newer Overlay banners and under the survey popup", () => {
      const host = render(
        banner({ position: { desktop: { placement: "top", layout: "overlay" }, phone: null } }),
        {
          onClick: mockOnClick(),
        }
      );
      const bar = buttonRule(host, undefined, BAR);

      expect(bar.position).toBe("fixed");
      expect(bar.top).toBe("var(--fb-creative-top,0px)");
      expect(bar.bottom).toBe("auto");
      expect(bar.left).toBe("0px");
      expect(bar.right).toBe("0px");
      expect(bar.zIndex).toBe("999998");
    });

    test("a bottom banner is an Overlay fixed at the bottom", () => {
      const host = render(
        banner({ position: { desktop: { placement: "bottom", layout: "overlay" }, phone: null } }),
        { onClick: mockOnClick() }
      );
      const bar = buttonRule(host, undefined, BAR);

      expect(bar.position).toBe("fixed");
      expect(bar.top).toBe("auto");
      expect(bar.bottom).toBe("var(--fb-creative-bottom,0px)");
    });

    test("takes its phone placement below 768 px", () => {
      const host = render(
        banner({
          position: {
            desktop: { placement: "top", layout: "inPage" },
            phone: { placement: "bottom", layout: "overlay" },
          },
        }),
        { onClick: mockOnClick() }
      );
      const phone = buttonRule(host, PHONE, BAR);

      expect(phone.position).toBe("fixed");
      expect(phone.bottom).toBe("var(--fb-creative-bottom,0px)");
      expect(phone.marginTop).toBe("0px");
    });

    test("a preview can force the phone placement, with no media query", () => {
      const host = render(
        banner({
          position: {
            desktop: { placement: "top", layout: "inPage" },
            phone: { placement: "bottom", layout: "overlay" },
          },
        }),
        { onClick: mockOnClick(), device: "phone" }
      );

      expect(styleText(host)).not.toContain("@media");
      expect(buttonRule(host, undefined, BAR).position).toBe("fixed");
    });

    test("appears in one step: nothing animates", () => {
      const text = styleText(render(banner(), { onClick: mockOnClick() }));

      expect(text).not.toMatch(/transition|animation/);
    });
  });

  describe("look", () => {
    const BAR = ".fb-creative-banner";
    const BUTTON = ".fb-creative-banner-button";

    /** The survey card for the bar, the survey button for its button: every value distinct. */
    const BANNER_STYLE: TCreativeStyle = {
      element: {
        light: { backgroundColor: "#fef3c7", textColor: "#111827", borderColor: "#d97706" },
        dark: { backgroundColor: "#1f2937", textColor: "#f9fafb", borderColor: null },
        desktop: { fontSize: 16, paddingX: 24, paddingY: 12 },
        phone: { fontSize: 14, paddingX: 12, paddingY: 8 },
        borderRadius: 0,
        fontWeight: 500,
      },
      button: {
        light: { backgroundColor: "#0b5394", textColor: "#ffffff", borderColor: null },
        dark: { backgroundColor: "#93c5fd", textColor: "#0f172a", borderColor: null },
        desktop: { fontSize: 15, paddingX: 18, paddingY: 9 },
        phone: { fontSize: 13, paddingX: 10, paddingY: 7 },
        borderRadius: 6,
        fontWeight: 600,
      },
      pageFont: false,
      customCss: null,
    };

    const draw = (overrides: Partial<TBannerView> = {}, appearance?: "light" | "dark") =>
      render(
        banner({
          style: BANNER_STYLE,
          buttonLabel: "Continue",
          destination: { type: "link", url: "https://example.com" },
          ...overrides,
        }),
        { onClick: mockOnClick(), appearance }
      );

    test("draws the bar in the computed light look, with its border along the edge facing the page", () => {
      const bar = buttonRule(draw(), undefined, BAR);

      expect(bar.color).toBe("rgb(17, 24, 39)");
      expect(bar.background).toBe("rgb(254, 243, 199)");
      expect(bar.borderColor).toBe("rgb(217, 119, 6)");
      expect(bar.borderWidth).toBe("0px 0px 1px");
      expect(bar.fontSize).toBe("16px");
      expect(bar.fontWeight).toBe("500");
      expect(bar.padding).toBe("12px 24px");
    });

    test("a bottom banner draws its border along its top edge", () => {
      const host = draw({ position: { desktop: { placement: "bottom", layout: "overlay" }, phone: null } });

      expect(buttonRule(host, undefined, BAR).borderWidth).toBe("1px 0px 0px");
    });

    test("draws its button as the survey button", () => {
      const button = buttonRule(draw(), undefined, BUTTON);

      expect(button.background).toBe("rgb(11, 83, 148)");
      expect(button.color).toBe("rgb(255, 255, 255)");
      expect(button.borderRadius).toBe("6px");
      expect(button.fontSize).toBe("15px");
      expect(button.fontWeight).toBe("600");
      expect(button.padding).toBe("9px 18px");
    });

    test("switches the bar and its button to their dark colours when the visitor's appearance is dark", () => {
      const host = draw({}, "dark");

      expect(barOf(host).getAttribute("data-appearance")).toBe("dark");
      const bar = buttonRule(host, undefined, `${BAR}[data-appearance=dark]`);
      expect(bar.background).toBe("rgb(31, 41, 55)");
      expect(bar.color).toBe("rgb(249, 250, 251)");
      const button = buttonRule(host, undefined, `${BAR}[data-appearance=dark] ${BUTTON}`);
      expect(button.background).toBe("rgb(147, 197, 253)");
      expect(button.color).toBe("rgb(15, 23, 42)");
    });

    test("uses its phone sizes below 768 px, with 44 px touch targets", () => {
      const host = draw({ dismissible: true });

      expect(buttonRule(host, PHONE, BAR).fontSize).toBe("14px");
      expect(buttonRule(host, PHONE, BAR).padding).toBe("8px 12px");
      expect(buttonRule(host, PHONE, BUTTON).fontSize).toBe("13px");
      expect(buttonRule(host, PHONE, BUTTON).minHeight).toBe("44px");
      expect(buttonRule(host, PHONE, ".fb-creative-banner-dismiss").height).toBe("44px");
      expect(buttonRule(host, PHONE, ".fb-creative-banner-dismiss").width).toBe("44px");
    });

    test("renders in the survey font unless Page font is on", () => {
      expect(buttonRule(draw(), undefined, BAR).fontFamily).toContain("Inter");

      const host = draw({ style: { ...BANNER_STYLE, pageFont: true } });
      expect(styleText(host)).toMatch(/^:host\{all:initial;display:block;font-family:inherit\}/);
      expect(buttonRule(host, undefined, BAR).fontFamily).toBe("inherit");
    });

    test("sizes everything in px, never in units that follow the host page's root font", () => {
      expect(styleText(draw())).not.toMatch(/\d(r?em)\b/);
    });

    test("applies its own CSS last", () => {
      const customCss = {
        light: "@layer fb-survey{.fb-creative-banner{letter-spacing:1px!important}}",
        dark: "@layer fb-survey-dark{.fb-creative-banner[data-appearance=dark]{color:#fff!important}}",
      };

      const text = styleText(draw({ style: { ...BANNER_STYLE, customCss } }));

      expect(text.endsWith(`@layer fb-survey-dark,fb-survey;${customCss.light}${customCss.dark}`)).toBe(true);
    });
  });
});
