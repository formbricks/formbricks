import { afterEach, describe, expect, test } from "vitest";
import { getScrollbarCss } from "@formbricks/types/scrollbar";
import { POPUP_STYLE, popupView, section } from "./__fixtures__/popup";
import { draw, removeDrawn } from "./__fixtures__/popup-dom";
import { getPopupImageWidth, popupContentFillsSection } from "./popup-css";

/**
 * The Pop-up's stylesheet as generated rules. jsdom lays nothing out, so the layout these rules make (the
 * phone width, the photo's crop, scrolling inside) is checked in a browser.
 */

const HEADLINE = { id: "headline", type: "headline", text: "Hello" } as const;

/** The rules inside the phone media query. */
const phoneRules = (css: string): string => /@media \(max-width: 767\.98px\)\{(.*?)\}@/.exec(css)?.[1] ?? "";

afterEach(removeDrawn);

describe("renderPopup: look", () => {
  test("applies the computed width, frame and items, both appearances keyed on the dialog", () => {
    const { css, dialog } = draw(popupView(), { appearance: "dark" });

    expect(dialog.dataset.appearance).toBe("dark");
    expect(css).toContain("width:480px;max-width:100%;max-height:100%");
    expect(css).toContain(".fb-creative-popup{color:#0f172a;background:#fefefe;border:0}");
    expect(css).toContain(
      ".fb-creative-popup[data-appearance=dark]{color:#f8fafc;background:#0b1120;border:1px solid #334155}"
    );
    expect(css).toContain(
      ".fb-creative-popup[data-appearance=dark] .fb-creative-popup-headline{color:#e2e8f0}"
    );
    expect(css).toContain(
      ".fb-creative-popup[data-appearance=dark] .fb-creative-popup-button{color:#042f2e;background:#14b8a6;border:0}"
    );
  });

  test("draws the Sections' colours, each in both appearances, the light one kept without a dark one", () => {
    const { css } = draw(
      popupView({
        sections: [
          section({ background: { type: "color", color: { light: "#ffeeaa", dark: "#332200" } } }),
          section({ contentBackground: { light: "#ffffff" }, items: [HEADLINE] }),
        ],
      })
    );

    expect(css).toContain(
      '.fb-creative-popup .fb-creative-popup-section[data-index="0"]{background:#ffeeaa}'
    );
    expect(css).toContain(
      '.fb-creative-popup[data-appearance=dark] .fb-creative-popup-section[data-index="0"]{background:#332200}'
    );
    expect(css).toContain(
      '.fb-creative-popup[data-appearance=dark] .fb-creative-popup-section[data-index="1"]>.fb-creative-popup-content[data-background]{background:#ffffff}'
    );
  });

  test("keeps the light text colours on a surface that looks the same in dark: a photo, a colour without a dark value", () => {
    const { shadow, css } = draw(
      popupView({
        sections: [
          section({ background: { type: "photo", url: "https://app.test/a.jpg" } }),
          section({ background: { type: "color", color: { light: "#ffffff" } } }),
          section({ background: { type: "color", color: { light: "#ffffff", dark: "#000000" } } }),
          section({
            background: { type: "photo", url: "https://app.test/a.jpg" },
            contentBackground: { light: "#ffffff", dark: "#111111" },
            items: [HEADLINE],
          }),
          section(),
        ],
      }),
      { appearance: "dark" }
    );
    const kept = Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-content")).map(
      (content) => content.dataset.appearance === "light"
    );

    expect(kept).toEqual([true, true, false, false, false]);
    expect(css).toContain(
      ".fb-creative-popup[data-appearance=dark] [data-appearance=light]>.fb-creative-popup-headline{color:#1e2a5a}"
    );
  });

  test("a Section photo covers its Section without sizing it, unless there is no content to size it", () => {
    const { css } = draw();

    expect(css).toContain(
      ".fb-creative-popup-section>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}"
    );
    expect(css).toContain(
      ".fb-creative-popup-section>img:not(:has(+:not(:empty))){position:static;grid-area:1/1;height:auto;max-height:480px}"
    );
  });

  test("scrolls with the survey's scrollbar in the kit's brand colour", () => {
    const view = popupView();
    const { css } = draw({ ...view, style: { ...view.style, scrollbarColor: "#1e40af" } });

    expect(css).toContain(getScrollbarCss(".fb-creative-popup>div", "#1e40af"));
    // A payload from an older server has no colour for it.
    expect(draw(view).css).not.toContain("scrollbar");
  });

  test("the survey's Section takes the full width whatever its side, and starts below the X", () => {
    const items = [{ id: "survey", type: "survey" }] as const;
    const { shadow, css } = draw(
      popupView({
        sections: [
          section({ contentPosition: "left", items: [...items] }),
          section({ contentPosition: "left", items: [HEADLINE] }),
        ],
      })
    );

    expect(
      Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-section")).map(
        (s) => s.dataset.fill !== undefined
      )
    ).toEqual([true, false]);
    expect(css).toContain(
      ".fb-creative-popup-section:not([data-fill])>.fb-creative-popup-content{width:60%}"
    );
    // After the sides' own rules, which weigh the same.
    expect(css).toContain("{justify-self:right}[data-fill]>.fb-creative-popup-content{justify-self:stretch}");
    expect(css).toMatch(
      /\.fb-creative-popup-section:first-child:not\(\[data-position=left\]:not\(\[data-fill\]\)\)>\.fb-creative-popup-content\{margin-top:\d+px\}/
    );
  });

  test("places content left, in the middle or right, and below 768 px gives left or right content the full width", () => {
    const { shadow, css } = draw();

    expect(
      Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-section")).map(
        (s) => s.dataset.position
      )
    ).toEqual(["left", "middle"]);
    // In the middle it stretches across the Section, as a grid item does by default.
    expect(css).toContain(
      "[data-position=middle]>.fb-creative-popup-content{align-items:center;text-align:center}"
    );
    expect(css).toMatch(
      /@media \(max-width: 767\.98px\)\{[^@]*\.fb-creative-popup-section:not\(\[data-fill\]\)>\.fb-creative-popup-content\{justify-self:stretch;width:auto\}/
    );
  });

  test("a preview can force the phone layout, with no media query", () => {
    const { css } = draw(popupView(), { device: "phone" });

    expect(css).not.toContain("@media (max-width");
    expect(css).toContain(".fb-creative-layer{padding:12px}");
    expect(css).toContain(".fb-creative-popup-button{font-size:17px;padding:13px 20px}");
  });

  test("fades in, except for visitors who ask for less motion, and never in a preview", () => {
    expect(draw().css).toMatch(
      /@media \(prefers-reduced-motion:reduce\)\{\.fb-creative-layer\{animation:none\}\}/
    );
    expect(draw(popupView(), { preview: true }).css).not.toContain("animation");
  });

  test("renders in the survey font unless Page font is on", () => {
    expect(draw().css).toContain("font-family:Inter,Helvetica,Arial,sans-serif");
    expect(draw(popupView({ style: { ...POPUP_STYLE, pageFont: true } })).css).toMatch(
      /^:host\{all:initial;font-family:inherit\}/
    );
  });

  test("applies its own CSS last, and keeps everything it sets from passing down to the survey", () => {
    const customCss = { light: "@layer fb-survey{.fb-creative-popup slot{color:red!important}}" };
    const { css } = draw(popupView({ style: { ...POPUP_STYLE, customCss } }));

    expect(css.endsWith(customCss.light)).toBe(true);
    // Declared before the custom CSS's layers, so its `!important` wins over theirs.
    expect(css.indexOf("@layer fb-creative-popup-slot{slot{all:initial!important")).toBeLessThan(
      css.indexOf("@layer fb-survey-dark,fb-survey;")
    );
  });

  test("below 768 px takes the viewport's width less the margin, whatever its width, keeping its corners", () => {
    const phone = phoneRules(draw().css);

    expect(phone).toContain(".fb-creative-layer{padding:12px}");
    expect(phone).toContain(".fb-creative-popup{width:100%}");
    // In landscape up to its own width; a forced phone preview never (the editor's window is landscape).
    expect(draw().css).toContain(
      ".fb-creative-popup-headline{font-size:22px}@media (orientation:landscape){.fb-creative-popup{width:480px}}}"
    );
    expect(phone).not.toContain("border-radius");
    const forced = draw(popupView(), { device: "phone" }).css;
    expect(forced).toContain(".fb-creative-popup{width:100%}");
    expect(forced).toContain("border-radius:16px");
    expect(forced).not.toContain("orientation");
    expect(draw(popupView(), { device: "desktop" }).css).not.toContain(".fb-creative-popup{width:100%}");
  });

  test("scrolls inside when taller than the viewport, with the X outside what scrolls", () => {
    const { css, shadow, dialog } = draw();
    const scroller = dialog.lastElementChild;
    // Its focus ring is drawn inside it, as the dialog clips anything outside; the dialog then draws a
    // ring of its own around itself in the frame's two colours, which shows whatever Section is under it.
    expect(css).toContain(".fb-creative-popup>div:focus-visible{outline-offset:-2px}");
    expect(css).toContain(
      ".fb-creative-popup:has(>div:focus-visible){box-shadow:0 0 0 2px #fefefe,0 0 0 4px #0f172a,0 25px 50px -12px #0004}"
    );
    expect(css).toContain(
      ".fb-creative-popup[data-appearance=dark]:has(>div:focus-visible){box-shadow:0 0 0 2px #0b1120,0 0 0 4px #f8fafc,0 25px 50px -12px #0004}"
    );
    // The cue that more is below takes the colour `markOverflow` reads from the Section at the edge.
    expect(css).toContain("color-mix(in srgb,var(--fb-more,currentColor) 25%,#0000)");

    expect(css).toContain("width:480px;max-width:100%;max-height:100%;overflow:hidden");
    expect(css).toContain(".fb-creative-popup>div{min-height:0;overflow:hidden auto");
    expect(scroller?.querySelector(".fb-creative-popup-section")).not.toBeNull();
    expect(shadow.querySelector(".fb-creative-popup-dismiss")?.parentElement).toBe(dialog);
  });

  test("keeps the X inside the rounded corner at any radius, and the first Section's content clear of it", () => {
    const at = (borderRadius: number) =>
      draw(popupView({ style: { ...POPUP_STYLE, frame: { ...POPUP_STYLE.frame, borderRadius } } }), {
        device: "desktop",
      }).css;

    expect(at(16)).toContain("top:12px;right:12px");
    expect(at(40)).toContain("top:12px;right:12px");
    expect(at(60)).toContain("top:18px;right:18px");
    const round = at(100);
    expect(round).toContain("top:30px;right:30px");
    // 30 px inset + 32 px X + 8 px.
    expect(round).toContain(
      ":not([data-position=left]:not([data-fill]))>.fb-creative-popup-content{margin-top:70px}"
    );
    // Content keeps out of the corners as the X does, Left content too, every Section's sides aligned.
    expect(round).toContain(".fb-creative-popup-content{margin-left:30px;margin-right:30px}");
    expect(round).toContain(
      ".fb-creative-popup-section:first-child>.fb-creative-popup-content{margin-top:30px}"
    );
    expect(round).toContain(
      ".fb-creative-popup-section:last-child>.fb-creative-popup-content{margin-bottom:30px}"
    );
    // Within the padding, nothing more.
    expect(at(40)).not.toContain(":last-child>.fb-creative-popup-content{margin-bottom");
  });

  test("resets what the dialog and its layer would inherit from the host, and sits above other creatives", () => {
    const { css } = draw();

    expect(css).toContain(".fb-creative-layer{all:initial;position:fixed;inset:0;z-index:999999;");
    expect(css).toContain(".fb-creative-popup{all:initial;position:relative;");
    // Page font: the layer lets the host's font through to the dialog, which inherits it.
    const pageFont = draw(popupView({ style: { ...POPUP_STYLE, pageFont: true } })).css;
    expect(pageFont).toContain(".fb-creative-layer{all:initial;font-family:inherit;position:fixed;");
    expect(pageFont).toContain("font-family:inherit;font-size:15px");
    // The survey slot keeps it too: its reset would otherwise hand the survey the browser's serif.
    expect(pageFont).toContain("slot{all:initial!important;font-family:inherit!important;");
  });

  test("keeps Left and Right on the sides the author picked, whatever the text direction", () => {
    const { css } = draw();

    expect(css).toContain("[data-position=left]>.fb-creative-popup-content{justify-self:left}");
    expect(css).toContain("[data-position=right]>.fb-creative-popup-content{justify-self:right}");
  });

  test("colours a Section's Headline and Text with the colours fitted to its surface, in both appearances", () => {
    const { css } = draw(
      popupView({
        sections: [
          section({ items: [HEADLINE] }),
          section({ background: { type: "color", color: { light: "#1e293b" } }, items: [HEADLINE] }),
        ],
        style: {
          ...POPUP_STYLE,
          sectionText: [null, { headline: ["#ffffff", "#fafafa"], text: ["#eeeeee", "#dddddd"] }],
        },
      })
    );
    const second = '.fb-creative-popup-section[data-index="1"]>* .fb-creative-popup';

    expect(css).not.toContain('.fb-creative-popup-section[data-index="0"]>*');
    expect(css).toContain(`.fb-creative-popup ${second}-headline{color:#ffffff}`);
    expect(css).toContain(`.fb-creative-popup[data-appearance=dark] ${second}-headline{color:#fafafa}`);
    expect(css).toContain(`.fb-creative-popup ${second}-text{color:#eeeeee}`);
    expect(css).toContain(`.fb-creative-popup[data-appearance=dark] ${second}-text{color:#dddddd}`);
    // The Section itself and its focus rings take the fitted Headline colour, so they show on that
    // surface too (the cue that more is below reads the Section's colour).
    expect(css).toContain('.fb-creative-popup .fb-creative-popup-section[data-index="1"]{color:#ffffff}');
    expect(css).toContain(
      '.fb-creative-popup[data-appearance=dark] .fb-creative-popup-section[data-index="1"]{color:#fafafa}'
    );
    expect(css).toContain(
      '.fb-creative-popup .fb-creative-popup-section[data-index="1"] :focus-visible{outline-color:#ffffff}'
    );
  });

  test("draws the Headline a size smaller on phones, and breaks only words that don't fit", () => {
    const { css } = draw();

    // ×1.25 of the question size instead of ×1.5: 26 px becomes 22 px.
    expect(POPUP_STYLE.headline.fontSize).toBe(26);
    expect(phoneRules(css)).toContain(".fb-creative-popup-headline{font-size:22px");
    expect(css).toContain("line-height:1.25;overflow-wrap:break-word}");
    expect(css).not.toContain("anywhere}");
  });

  test("puts the kit logo's background colour behind a Brand kit logo Image only", () => {
    const view = popupView({
      sections: [
        section({
          items: [
            {
              id: "logo",
              type: "image",
              url: "https://app.test/logo.png",
              width: "small",
              alt: "",
              logo: true,
            },
            { id: "photo", type: "image", url: "https://app.test/a.png", width: "small", alt: "" },
          ],
        }),
      ],
    });
    const { css, shadow } = draw({ ...view, style: { ...view.style, logoBackground: "#ffffff" } });

    expect(css).toContain(".fb-creative-popup-image[data-logo]{background:#ffffff}");
    expect(
      Array.from(shadow.querySelectorAll(".fb-creative-popup-image")).map((image) =>
        image.hasAttribute("data-logo")
      )
    ).toEqual([true, false]);
    expect(draw(view).css).not.toContain("[data-logo]");
  });

  test("puts the light frame colour behind a Section photo, so its kept light text reads if the photo fails", () => {
    expect(draw().css).toContain('.fb-creative-popup-section[data-index="0"]{background:#fefefe}');
  });

  test("draws no empty card for a Section whose content background has no items", () => {
    const { shadow } = draw(
      popupView({
        sections: [
          section({ contentBackground: { light: "#ffffff" } }),
          section({ contentBackground: { light: "#ffffff" }, items: [HEADLINE] }),
        ],
      })
    );

    expect(
      Array.from(shadow.querySelectorAll<HTMLElement>(".fb-creative-popup-content")).map((content) =>
        content.hasAttribute("data-background")
      )
    ).toEqual([false, true]);
  });
});

describe("popupContentFillsSection", () => {
  const survey = [{ type: "headline" }, { type: "survey" }];

  test.each([
    { name: "content in the middle", background: "photo", contentPosition: "middle", items: [], fills: true },
    { name: "the survey set left", background: "none", contentPosition: "left", items: survey, fills: true },
    {
      name: "the survey set right",
      background: "color",
      contentPosition: "right",
      items: survey,
      fills: true,
    },
    {
      name: "the survey on a photo",
      background: "photo",
      contentPosition: "left",
      items: survey,
      fills: false,
    },
    {
      name: "other content set left",
      background: "color",
      contentPosition: "left",
      items: [{ type: "text" }],
      fills: false,
    },
  ] as const)("$name: $fills", ({ background, contentPosition, items, fills }) => {
    expect(popupContentFillsSection({ background: { type: background }, contentPosition, items })).toBe(
      fills
    );
  });
});

describe("getPopupImageWidth", () => {
  const at = (overrides: Partial<Parameters<typeof getPopupImageWidth>[0]>) =>
    getPopupImageWidth({
      width: 400,
      padding: 24,
      borderRadius: 8,
      contentFills: true,
      contentBackground: false,
      imageWidth: "full",
      ...overrides,
    });

  test("follows the stylesheet: the content less its margins, or 60 % of the dialog when it doesn't fill it", () => {
    expect(at({})).toBe(352);
    expect(at({ imageWidth: "small" })).toBe(88);
    expect(at({ contentFills: false })).toBe(240);
    expect(at({ contentFills: false, contentBackground: true })).toBe(192);
    // A corner inset larger than the padding sets the margins of middle content.
    expect(at({ padding: 10, borderRadius: 100 })).toBe(340);
  });
});
