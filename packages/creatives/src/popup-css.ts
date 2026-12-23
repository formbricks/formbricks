import { getScrollbarCss } from "@formbricks/types/scrollbar";
import { CREATIVE_PHONE_MEDIA, SURVEY_FONT, colorsCss, deviceSizeCss, withSharedCss } from "./render";
import type { TCreativeColors, TPopupColor, TPopupSectionView, TPopupView } from "./types";

/**
 * The Pop-up's stylesheet (`renderPopup`): generated rules for its computed look and its Sections' author
 * colours, written with `textContent` into one nonced style element, never into `style` attributes.
 */

/** The class of the dialog, the root a Pop-up's own Custom CSS is scoped to. */
export const POPUP_ROOT_CLASS = "fb-creative-popup";

/**
 * Every customer-facing class of a Pop-up (spec 6), the root first: what its own Custom CSS can target, and
 * what the editor lists next to it. A contract once shipped. No class for the survey area.
 */
export const POPUP_CLASS_NAMES = [
  POPUP_ROOT_CLASS,
  `${POPUP_ROOT_CLASS}-section`,
  `${POPUP_ROOT_CLASS}-content`,
  `${POPUP_ROOT_CLASS}-image`,
  `${POPUP_ROOT_CLASS}-headline`,
  `${POPUP_ROOT_CLASS}-text`,
  `${POPUP_ROOT_CLASS}-button`,
  `${POPUP_ROOT_CLASS}-dismiss`,
] as const;

/** Space between the viewport's edges and the dialog, per device. */
const VIEWPORT_MARGIN = { desktop: 24, phone: 12 } as const;

/** The X's size per device (44 px touch target on phones, as the Banner's Dismiss). */
const DISMISS_SIZE = { desktop: 32, phone: 44 } as const;

/**
 * How far the X sits from the top and right edges: 12 px, and more as the corner rounds, so the rounded
 * corner never clips it (at a 100 px radius it sits 30 px in, inside the curve, at either size).
 */
export const getDismissInset = (radius: number): number => Math.max(12, Math.ceil(radius * 0.3));

/** The dialog's drop shadow. */
const DIALOG_SHADOW = "0 25px 50px -12px #0004";

/** The share of a Section's width that content set to sit left or right takes on desktop, unless it fills it. */
const SIDE_CONTENT_SHARE = 0.6;

/**
 * Whether a Section's content takes its full width on desktop (`data-fill`): in the middle, and with the
 * survey in it whatever its side, so the questions fill the Pop-up. Not on a photo, which content set to sit
 * left or right leaves in view.
 */
export const popupContentFillsSection = ({
  background,
  contentPosition,
  items,
}: Readonly<{
  background: Readonly<{ type: string }>;
  contentPosition: TPopupSectionView["contentPosition"];
  items: readonly Readonly<{ type: string }>[];
}>): boolean =>
  contentPosition === "middle" ||
  (background.type !== "photo" && items.some(({ type }) => type === "survey"));

/** The share of its content's width an Image takes at each of its widths (`data-width`). */
const IMAGE_WIDTH_SHARE = { small: 0.25, medium: 0.5, full: 1 } as const;

/**
 * The width an Image is drawn at on desktop, in px, as this stylesheet lays it out: its share of its
 * content, which is the dialog less the content's margins (the padding, or the corner inset when that is
 * larger), or 60 % of the dialog when it doesn't fill its Section (`popupContentFillsSection`), and less its
 * padding behind a content background.
 * The editor compares it with the file's own width to warn about a stretched image.
 */
export const getPopupImageWidth = ({
  width,
  padding,
  borderRadius,
  contentFills,
  contentBackground,
  imageWidth,
}: Readonly<{
  width: number;
  padding: number;
  borderRadius: number;
  contentFills: boolean;
  contentBackground: boolean;
  imageWidth: keyof typeof IMAGE_WIDTH_SHARE;
}>): number => {
  const content = contentFills
    ? width - 2 * Math.max(padding, getDismissInset(borderRadius))
    : width * SIDE_CONTENT_SHARE;
  return (content - (contentBackground ? 2 * padding : 0)) * IMAGE_WIDTH_SHARE[imageWidth];
};

/**
 * A colour the author picked, only as `#rrggbb` (the API's pattern): it is written into the stylesheet.
 * The computed look (`TPopupStyle`) is built by the server and trusted as it is.
 */
const HEX = /^#[\da-f]{6}$/i;

/** `[light, dark]` of an author's colour, or `null` for an invalid one. */
export const toColors = (color: TPopupColor | null): [string, string] | null =>
  color && HEX.test(color.light)
    ? [color.light, color.dark && HEX.test(color.dark) ? color.dark : color.light]
    : null;

/** Stylesheet rules for one selector in both appearances, keyed on the dialog's `data-appearance`. */
const appearanceRules = (selector: string, property: string, [light, dark]: readonly string[]): string =>
  `.${POPUP_ROOT_CLASS} ${selector}{${property}:${light}}.${POPUP_ROOT_CLASS}[data-appearance=dark] ${selector}{${property}:${dark}}`;

const HEADLINE_CLASS = `.${POPUP_ROOT_CLASS}-headline`;
const TEXT_CLASS = `.${POPUP_ROOT_CLASS}-text`;

/**
 * The Sections' author colours: a Section background and a content background each, per appearance, and
 * the text colours fitted to them. Keyed on the Section's `data-index`, not its position, which changes
 * when a failed image takes a Section off.
 */
const sectionColorsCss = (
  sections: readonly TPopupSectionView[],
  { frame, sectionText }: TPopupView["style"]
): string =>
  sections
    .map(({ background, contentBackground }, index) => {
      const section = `.${POPUP_ROOT_CLASS}-section[data-index="${index}"]`;
      const text = sectionText?.[index];
      // A content background is drawn only behind items (`data-background`), never as an empty card.
      const content = `${section}>.${POPUP_ROOT_CLASS}-content[data-background]`;
      const backgroundColors = background.type === "color" ? toColors(background.color) : null;
      const contentColors = toColors(contentBackground);
      return (
        (backgroundColors ? appearanceRules(section, "background", backgroundColors) : "") +
        // Behind a photo, the light frame colour: the light text kept on it stays readable without it.
        (background.type === "photo" ? `${section}{background:${frame.light.backgroundColor}}` : "") +
        (contentColors
          ? appearanceRules(content, "background", contentColors) +
            `${content}{border-radius:${Math.round(frame.borderRadius * 0.75)}px}`
          : "") +
        // Headline and Text colours the server fitted to this Section's surface, in both appearances, and
        // focus rings and the Section's own colour (what the cue that more is below takes) in the
        // Headline's, so they show on that surface too.
        (text
          ? appearanceRules(section, "color", text.headline) +
            appearanceRules(`${section}>* ${HEADLINE_CLASS}`, "color", text.headline) +
            appearanceRules(`${section}>* ${TEXT_CLASS}`, "color", text.text) +
            appearanceRules(`${section} :focus-visible`, "outline-color", text.headline)
          : "")
      );
    })
    .join("");

/**
 * What changes with the device: the margin around the dialog, the space in Sections and content
 * backgrounds, the X, the first Section's room for the X, content in the rounded corners, and on phones
 * a smaller Headline and content set to sit left or right taking the full width.
 *
 * `onSite`: drawn on a site, where the viewport is the phone's, rather than forced for a preview.
 */
const deviceCss = (view: TPopupView, isPhone: boolean, onSite: boolean): string => {
  const { frame, headline, width } = view.style;
  const padding = frame.padding[isPhone ? "phone" : "desktop"];
  const dismiss = DISMISS_SIZE[isPhone ? "phone" : "desktop"];
  const inset = getDismissInset(frame.borderRadius);
  // Room the first Section's content keeps above it where the X could sit over it.
  const dismissClearance = inset + dismiss + 8;
  const root = `.${POPUP_ROOT_CLASS}`;
  const content = `${root}-content`;
  const side = `${root}-section:not([data-fill])>${content}`;
  // The X sits over the top right of the first Section: content that reaches there starts below it. On
  // phones content set to sit left reaches there too; the selectors weigh the same on both devices.
  const first = `${root}-section:first-child`;
  const last = `${root}-section:last-child`;
  const firstFillsOrNotLeft = `${first}:not([data-position=left]:not([data-fill]))>${content}`;
  const firstReachesDismiss = isPhone ? `${first}>${content},${firstFillsOrNotLeft}` : firstFillsOrNotLeft;
  // Content keeps out of the rounded corners as the X does, so a large radius never cuts off its text:
  // the first Section's top, the last one's bottom, and every Section's sides, so their edges line up.
  const corner =
    inset > padding
      ? `${content}{margin-left:${inset}px;margin-right:${inset}px}` +
        `${first}>${content}{margin-top:${inset}px}${last}>${content}{margin-bottom:${inset}px}`
      : "";
  // In landscape on a site, a phone gives the dialog up to its own width (a forced preview can't tell).
  const landscape = onSite ? `@media (orientation:landscape){${root}{width:${width}px}}` : "";
  return (
    `.fb-creative-layer{padding:${VIEWPORT_MARGIN[isPhone ? "phone" : "desktop"]}px}` +
    `${content}{margin:${padding}px}${content}[data-background]{padding:${padding}px}` +
    corner +
    `${firstReachesDismiss}{margin-top:${Math.max(padding, dismissClearance)}px}` +
    `${root}-dismiss{width:${dismiss}px;height:${dismiss}px}` +
    `${root}-button{${deviceSizeCss(view.style.button[isPhone ? "phone" : "desktop"])}}` +
    // On phones the dialog takes the viewport's width less the margin, whatever its width (in landscape
    // up to its width); corners stay. The Headline is a size smaller (×1.25 of the question size).
    (isPhone
      ? `${root}{width:100%}${side}{justify-self:stretch;width:auto}` +
        `${root}-headline{font-size:${Math.round((headline.fontSize * 5) / 6)}px}` +
        landscape
      : `${side}{width:${SIDE_CONTENT_SHARE * 100}%}`)
  );
};

/**
 * The Pop-up's stylesheet. Everything is px: the page's root font size can't scale it. Width, colours and
 * sizes come from the computed look; the Sections' author colours become rules of their own. Desktop
 * values sit outside the phone media query and phone values inside it; a forced `device` draws that
 * device's values with no query.
 */
export const popupCss = (
  view: TPopupView,
  device: "desktop" | "phone" | undefined,
  preview: boolean
): string => {
  const { style, sections } = view;
  const { frame, headline, text, button, width } = style;
  const root = `.${POPUP_ROOT_CLASS}`;
  const inset = getDismissInset(frame.borderRadius);
  // The X takes the frame's colours, so it shows on a photo too; focus rings take the frame's text colour.
  // The box that scrolls also gets a ring around the dialog, in the frame's two colours, which shows
  // whatever Section sits under its own ring; the dialog keeps its drop shadow.
  const frameCss = (scope: string, colors: TCreativeColors): string =>
    `${scope}{${colorsCss(colors)}}${scope} ${root}-dismiss{background:${colors.backgroundColor};color:${colors.textColor}}` +
    `${scope} :focus-visible{outline-color:${colors.textColor}}` +
    `${scope}:has(>div:focus-visible){box-shadow:0 0 0 2px ${colors.backgroundColor},0 0 0 4px ${colors.textColor},${DIALOG_SHADOW}}`;
  const deviceRules =
    device === undefined
      ? `${deviceCss(view, false, true)}@media ${CREATIVE_PHONE_MEDIA}{${deviceCss(view, true, true)}}`
      : deviceCss(view, device === "phone", false);
  const fade = preview
    ? ""
    : `.fb-creative-layer{animation:fb-creative-popup-fade .2s ease-out}@keyframes fb-creative-popup-fade{from{opacity:0}}` +
      `@media (prefers-reduced-motion:reduce){.fb-creative-layer{animation:none}}`;

  return withSharedCss(
    style,
    // The layer covers the viewport and centres the dialog; without a backdrop it lets every click
    // through to the page except on the dialog.
    // Both reset everything they would inherit from the host, which page CSS can reach (a `*` rule beats
    // `:host`), except the page font when Page font is on. `all` leaves `direction` alone: the dialog's
    // own `dir` sets it. The layer sits above the other creatives (999,998), at the website survey's
    // 999,999: a Pop-up and a website survey never show together (one survey slot), and a Feedback button
    // or Banner drawn later must not land above its backdrop. Survey dropdowns (1,000,000) open above it.
    `.fb-creative-layer{all:initial;${style.pageFont ? "font-family:inherit;" : ""}position:fixed;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center}` +
      `.fb-creative-layer[data-modal=false]{pointer-events:none}` +
      // Once shown, the dialog keeps its top (`renderPopup`) instead of re-centring as it changes height.
      `.fb-creative-layer[data-anchored]{align-items:flex-start}` +
      `.fb-creative-backdrop{position:absolute;inset:0;background:${style.overlay ?? "transparent"}}` +
      // The dialog never outgrows the layer: it scrolls inside, and the X stays put above what scrolls.
      `${root}{all:initial;position:relative;box-sizing:border-box;display:flex;flex-direction:column;width:${width}px;max-width:100%;max-height:100%;overflow:hidden;border-radius:${frame.borderRadius}px;box-shadow:${DIALOG_SHADOW};font-family:${style.pageFont ? "inherit" : SURVEY_FONT};font-size:${text.fontSize}px;line-height:1.5;pointer-events:auto;outline:none}` +
      `${root} :focus-visible{outline:2px solid;outline-offset:2px}` +
      frameCss(root, frame.light) +
      frameCss(`${root}[data-appearance=dark]`, frame.dark) +
      `${root}>div{min-height:0;overflow:hidden auto;overscroll-behavior:contain}${root}>div:focus-visible{outline-offset:-2px}` +
      // The survey's own scrollbar, in the Pop-up kit's brand colour.
      (style.scrollbarColor ? getScrollbarCss(`${root}>div`, style.scrollbarColor) : "") +
      // While there is more below (`data-more`), a soft shade at the box's bottom edge says so, in the
      // colour of the Section there (`--fb-more`, set by `markOverflow`), so it shows on a dark one too.
      `${root}>div[data-more]::after{content:"";position:sticky;bottom:0;display:block;height:24px;margin-top:-24px;background:linear-gradient(#0000,color-mix(in srgb,var(--fb-more,currentColor) 25%,#0000));pointer-events:none}` +
      `${root}-dismiss{all:unset;position:absolute;top:${inset}px;right:${inset}px;z-index:1;display:grid;place-items:center;border-radius:50%;cursor:pointer;box-shadow:0 1px 3px #0003}` +
      // A Section's photo is only its background: it covers the Section edge to edge, cropped from its
      // centre, and never sets its size, which is its content's. Without content to size it
      // (`data-photo-only`), it is as tall as the photo at the Section's width, at most square at the
      // dialog's width. An attribute, not `:has()`: a browser without it would drop the rule and the photo.
      `${root}-section{position:relative;display:grid;grid-template-columns:minmax(0,1fr)}` +
      `${root}-section>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}` +
      `${root}-section[data-photo-only]>img{position:static;grid-area:1/1;height:auto;max-height:${width}px}` +
      `${root}-content{grid-area:1/1;position:relative;align-self:center;box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:12px;min-width:0}` +
      `[data-position=middle]>${root}-content{align-items:center;text-align:center}` +
      // Two Sections without a background in a row share the space between them, as one would.
      `[data-plain]+[data-plain]>${root}-content{margin-top:0}` +
      // Left and right are the sides the author picked, whatever the text direction.
      `[data-position=left]>${root}-content{justify-self:left}[data-position=right]>${root}-content{justify-self:right}` +
      // The survey's Section takes the full width whatever its side (`popupContentFillsSection`).
      `[data-fill]>${root}-content{justify-self:stretch}` +
      `${root}-image{max-width:100%;height:auto}` +
      Object.entries(IMAGE_WIDTH_SHARE)
        .map(([name, share]) => `[data-width=${name}]{width:${share * 100}%}`)
        .join("") +
      `${root}-headline{margin:0;align-self:stretch;font-size:${headline.fontSize}px;font-weight:${headline.fontWeight};line-height:1.25;overflow-wrap:break-word}` +
      `${root}-text{margin:0;align-self:stretch;font-weight:${text.fontWeight};white-space:pre-line;overflow-wrap:break-word}` +
      `${root}-text a{color:inherit;text-decoration:underline}` +
      appearanceRules(`${root}-headline`, "color", [headline.light, headline.dark]) +
      appearanceRules(`${root}-text`, "color", [text.light, text.dark]) +
      // Content on a surface that looks the same in dark (a photo, a colour without a dark value) keeps
      // its light text colours, so it stays readable on it.
      `${root}[data-appearance=dark] [data-appearance=light]>${root}-headline{color:${headline.light}}` +
      `${root}[data-appearance=dark] [data-appearance=light]>${root}-text{color:${text.light}}` +
      `${root}[data-appearance=dark] [data-appearance=light] :focus-visible{outline-color:${frame.light.textColor}}` +
      `${root}-button{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;max-width:100%;cursor:pointer;text-align:center;line-height:1.25;overflow-wrap:anywhere;font-weight:${button.fontWeight};border-radius:${button.borderRadius}px;${colorsCss(button.light)}}` +
      `${root}[data-appearance=dark] ${root}-button{${colorsCss(button.dark)}}` +
      `${root}-button:hover{opacity:.9}${root}-button:active{opacity:.8}` +
      // The kit logo's own background colour, behind a "Brand kit logo" Image, as the survey card draws it.
      (style.logoBackground ? `${root}-image[data-logo]{background:${style.logoBackground}}` : "") +
      sectionColorsCss(sections, style) +
      deviceRules +
      fade +
      // The survey shows through the slot and inherits from it. The slot is reset in the first layer, so
      // no Pop-up CSS, `!important` included, passes a property down to the questions or shrinks their
      // width. Custom properties (`--*`) are not reset and still inherit. The font is the one property let
      // through: a survey on the page's font inherits it, and `initial` would be the browser's serif.
      `@layer fb-creative-popup-slot{slot{all:initial!important;font-family:inherit!important;display:block!important;align-self:stretch!important;min-width:0!important}}`
  );
};
