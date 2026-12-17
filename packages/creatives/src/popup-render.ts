import {
  CREATIVE_PHONE_MEDIA,
  SURVEY_FONT,
  Z_INDEX,
  colorsCss,
  deviceSizeCss,
  drawButton,
  drawIcon,
  drawMessage,
  withSharedCss,
} from "./render";
import type { TCreativeColors, TPopupColor, TPopupItemView, TPopupSectionView, TPopupView } from "./types";

/**
 * Draws a Pop-up (ADR 0005, 0106): a dialog over an optional backdrop, built from Sections that hold
 * content items, in its own shadow root. Kept out of the old script's bundle: only the web shell and the
 * editor preview import it (ADR 0107).
 */

/** The class of the dialog, the root a Pop-up's own Custom CSS is scoped to. */
export const POPUP_ROOT_CLASS = "fb-creative-popup";

/**
 * The name of the slot the Survey item draws. The shell mounts the survey into a child of the host
 * element with this `slot` attribute; it stays in the page's DOM, where the survey's CSS reaches it.
 */
export const POPUP_SURVEY_SLOT = "survey";

export type TPopupCloseReason = "dismiss" | "escape" | "backdrop";

export interface TRenderPopupOptions {
  /** The Button's press. The caller opens its Destination and takes the Pop-up off (`remove`). */
  onClick: () => void;
  /**
   * The visitor closed it: the X, Esc, or a click on the backdrop. The Pop-up stays where it is: the
   * caller takes it off (`remove`), or keeps it (a preview).
   */
  onClose: (reason: TPopupCloseReason) => void;
  /** The page's CSP nonce, for the shadow root's style element. */
  nonce?: string;
  /** Where the host element goes. Defaults to the end of `<body>`. */
  root?: HTMLElement;
  /** The visitor's appearance, already resolved; light by default. Sets the dialog's `data-appearance`. */
  appearance?: "light" | "dark";
  /** Forces the desktop or the phone layout, for a preview; by default the viewport width decides. */
  device?: "desktop" | "phone";
  /**
   * The editor preview: the Pop-up takes no focus, holds none and gives none back, listens for nothing
   * on the page (Esc) and does not fade in. The X and the backdrop still call `onClose`.
   */
  preview?: boolean;
}

export interface TPopupHandle {
  /** The element added to the page. The shell mounts the survey into a child with `slot="survey"`. */
  host: HTMLElement;
  /**
   * Takes the Pop-up off the page and stops listening. Focus goes back to where it was before the
   * Pop-up opened, when it was inside the Pop-up (or nowhere). Safe to call more than once.
   */
  remove: () => void;
}

/** Space between the viewport's edges and the dialog, per device. */
const VIEWPORT_MARGIN = { desktop: 24, phone: 12 } as const;

/** The X's size per device (44 px touch target on phones, as the Banner's Dismiss) and its inset. */
const DISMISS_SIZE = { desktop: 32, phone: 44 } as const;
const DISMISS_INSET = 12;

/** Room the first Section's content keeps above it where the X could sit over it. */
const dismissClearance = (isPhone: boolean): number =>
  DISMISS_INSET + DISMISS_SIZE[isPhone ? "phone" : "desktop"] + 8;

/** The share of a Section's width that content set to sit left or right takes on desktop. */
const SIDE_CONTENT_WIDTH = "60%";

const DEFAULT_CLOSE_LABEL = "Close";

/** A colour the author picked, only as `#rgb`/`#rrggbb`: it is written into the stylesheet. */
const HEX = /^#(?:[\da-f]{3}){1,2}$/i;

/** `[light, dark]` of an author's colour, or `null` for an invalid one. */
const toColors = (color: TPopupColor | null): [string, string] | null =>
  color && HEX.test(color.light)
    ? [color.light, color.dark && HEX.test(color.dark) ? color.dark : color.light]
    : null;

/** Stylesheet rules for one selector in both appearances, keyed on the dialog's `data-appearance`. */
const appearanceRules = (selector: string, property: string, [light, dark]: [string, string]): string =>
  `.${POPUP_ROOT_CLASS} ${selector}{${property}:${light}}.${POPUP_ROOT_CLASS}[data-appearance=dark] ${selector}{${property}:${dark}}`;

/** The Sections' author colours: a Section background and a content background each, per appearance. */
const sectionColorsCss = (sections: readonly TPopupSectionView[], radius: number): string =>
  sections
    .map(({ background, contentBackground }, index) => {
      const section = `.${POPUP_ROOT_CLASS}-section:nth-child(${index + 1})`;
      const backgroundColors = background.type === "color" ? toColors(background.color) : null;
      const contentColors = toColors(contentBackground);
      return (
        (backgroundColors ? appearanceRules(section, "background", backgroundColors) : "") +
        (contentColors
          ? appearanceRules(`${section}>.${POPUP_ROOT_CLASS}-content`, "background", contentColors) +
            `${section}>.${POPUP_ROOT_CLASS}-content{border-radius:${radius}px}`
          : "")
      );
    })
    .join("");

/**
 * What changes with the device: the margin around the dialog, the space in Sections and content
 * backgrounds, the X, the first Section's room for the X, and content set to sit left or right, which
 * takes the full width on phones.
 */
const deviceCss = (view: TPopupView, isPhone: boolean): string => {
  const padding = view.style.frame.padding[isPhone ? "phone" : "desktop"];
  const dismiss = DISMISS_SIZE[isPhone ? "phone" : "desktop"];
  const root = `.${POPUP_ROOT_CLASS}`;
  const content = `${root}-content`;
  const side = `${root}-section:not([data-position=middle])>${content}`;
  // The X sits over the top right of the first Section: content that reaches there starts below it. On
  // phones content set to sit left reaches there too; both selectors weigh the same on both devices.
  const first = `${root}-section:first-child`;
  const firstNotLeft = `${first}:not([data-position=left])>${content}`;
  const firstReachesDismiss = isPhone ? `${first}>${content},${firstNotLeft}` : firstNotLeft;
  return (
    `.fb-creative-layer{padding:${VIEWPORT_MARGIN[isPhone ? "phone" : "desktop"]}px}` +
    `${content}{margin:${padding}px}${content}[data-background]{padding:${padding}px}` +
    `${firstReachesDismiss}{margin-top:${Math.max(padding, dismissClearance(isPhone))}px}` +
    `${root}-dismiss{width:${dismiss}px;height:${dismiss}px}` +
    `${root}-button{${deviceSizeCss(view.style.button[isPhone ? "phone" : "desktop"])}}` +
    (isPhone ? `${side}{justify-self:stretch;width:auto}` : `${side}{width:${SIDE_CONTENT_WIDTH}}`)
  );
};

/**
 * The Pop-up's stylesheet. Everything is px: the page's root font size can't scale it. Width, colours and
 * sizes come from the computed look; the Sections' author colours become rules of their own. Desktop
 * values sit outside the phone media query and phone values inside it; a forced `device` draws that
 * device's values with no query.
 */
const popupCss = (view: TPopupView, device: "desktop" | "phone" | undefined, preview: boolean): string => {
  const { style, sections } = view;
  const { frame, headline, text, button, width } = style;
  const root = `.${POPUP_ROOT_CLASS}`;
  // The X takes the frame's colours, so it shows on a photo too; focus rings take the frame's text colour.
  const frameCss = (scope: string, colors: TCreativeColors): string =>
    `${scope}{${colorsCss(colors)}}${scope} ${root}-dismiss{background:${colors.backgroundColor};color:${colors.textColor}}` +
    `${scope} :focus-visible{outline-color:${colors.textColor}}`;
  const deviceRules =
    device === undefined
      ? `${deviceCss(view, false)}@media ${CREATIVE_PHONE_MEDIA}{${deviceCss(view, true)}}`
      : deviceCss(view, device === "phone");
  const fade = preview
    ? ""
    : `.fb-creative-layer{animation:fb-creative-popup-fade .2s ease-out}@keyframes fb-creative-popup-fade{from{opacity:0}}` +
      `@media (prefers-reduced-motion:reduce){.fb-creative-layer{animation:none}}`;

  return withSharedCss(
    style,
    // The layer covers the viewport and centres the dialog; without a backdrop it lets every click
    // through to the page except on the dialog.
    `.fb-creative-layer{position:fixed;inset:0;z-index:${Z_INDEX};box-sizing:border-box;display:flex;align-items:center;justify-content:center}` +
      `.fb-creative-layer[data-modal=false]{pointer-events:none}` +
      `.fb-creative-backdrop{position:absolute;inset:0;background:${style.overlay ?? "transparent"}}` +
      // The dialog never outgrows the layer: it scrolls inside, and the X stays put above what scrolls.
      `${root}{position:relative;box-sizing:border-box;display:flex;flex-direction:column;width:${width}px;max-width:100%;max-height:100%;overflow:hidden;border-radius:${frame.borderRadius}px;box-shadow:0 25px 50px -12px rgba(0,0,0,.25);font-family:${style.pageFont ? "inherit" : SURVEY_FONT};font-size:${text.fontSize}px;line-height:1.5;text-align:left;pointer-events:auto;outline:none}` +
      `${root} :focus-visible{outline:2px solid;outline-offset:2px}` +
      frameCss(root, frame.light) +
      frameCss(`${root}[data-appearance=dark]`, frame.dark) +
      `${root}>div{min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain}` +
      `${root}-dismiss{all:unset;position:absolute;top:${DISMISS_INSET}px;right:${DISMISS_INSET}px;z-index:1;box-sizing:border-box;display:flex;align-items:center;justify-content:center;border-radius:50%;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.2)}` +
      // A Section stacks its photo and its content in one grid cell: it is as tall as the photo at the
      // Section's width (at most square at the dialog's width), or as its content when that is taller,
      // and the photo then covers it, cropped from its centre.
      `${root}-section{position:relative;display:grid;grid-template-columns:minmax(0,1fr)}` +
      `${root}-section>img{grid-area:1/1;display:block;width:100%;height:auto;min-height:100%;max-height:${width}px;align-self:stretch;object-fit:cover;object-position:center}` +
      `${root}-content{grid-area:1/1;position:relative;align-self:center;box-sizing:border-box;display:flex;flex-direction:column;align-items:flex-start;gap:12px;min-width:0}` +
      `[data-position=middle]>${root}-content{justify-self:stretch;align-items:center;text-align:center}` +
      `[data-position=left]>${root}-content{justify-self:start}[data-position=right]>${root}-content{justify-self:end}` +
      `${root}-image{display:block;max-width:100%;height:auto}` +
      `${root}-image[data-width=small]{width:25%}${root}-image[data-width=medium]{width:50%}${root}-image[data-width=full]{width:100%}` +
      `${root}-headline{margin:0;align-self:stretch;font-size:${headline.fontSize}px;font-weight:${headline.fontWeight};line-height:1.25;overflow-wrap:anywhere}` +
      `${root}-text{margin:0;align-self:stretch;font-weight:${text.fontWeight};white-space:pre-line;overflow-wrap:anywhere}` +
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
      sectionColorsCss(sections, Math.round(frame.borderRadius * 0.75)) +
      deviceRules +
      fade +
      // The survey shows through the slot, and inherits from it. In the first layer, so even `!important`
      // Pop-up CSS can't pass anything down to the questions, nor shrink their width.
      `@layer fb-creative-popup-slot{slot{all:initial!important;display:block!important;align-self:stretch!important;min-width:0!important}}`
  );
};

/** The element focused in the page, inside shadow roots too; `null` when nothing is. */
const getFocused = (doc: Document): Element | null => {
  let focused = doc.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused === doc.body ? null : focused;
};

/** What a visitor can reach with Tab, before checking where it sits. */
const TABBABLE =
  "a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex],[contenteditable]:not([contenteditable=false])";

/**
 * What Tab reaches in the dialog, in the order a visitor meets it: the shadow tree, with what is assigned
 * to the survey slot at the slot's place.
 */
const getTabbables = (dialog: Element): HTMLElement[] => {
  const found: HTMLElement[] = [];
  const visit = (element: Element): void => {
    if (element.localName === "slot") {
      (element as HTMLSlotElement).assignedElements({ flatten: true }).forEach(visit);
      return;
    }
    if (
      element instanceof HTMLElement &&
      element.matches(TABBABLE) &&
      element.tabIndex >= 0 &&
      // Hidden parts of the survey (another card, a closed panel) are skipped where the browser can tell.
      ((element as Partial<Pick<Element, "checkVisibility">>).checkVisibility?.({
        visibilityProperty: true,
      }) ??
        true)
    ) {
      found.push(element);
    }
    Array.from(element.children).forEach(visit);
  };
  Array.from(dialog.children).forEach(visit);
  return found;
};

/** A link to a page opens in a new tab, so the Pop-up and the page stay; `mailto:` and `tel:` don't. */
const drawText = (doc: Document, { runs }: Extract<TPopupItemView, { type: "text" }>): HTMLElement => {
  const paragraph = drawMessage(doc, runs);
  paragraph.className = `${POPUP_ROOT_CLASS}-text`;
  for (const link of Array.from(paragraph.querySelectorAll("a"))) {
    if (/^(?:mailto|tel):/i.test(link.getAttribute("href") ?? "")) continue;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  return paragraph;
};

const createElement = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string
): HTMLElementTagNameMap[K] => {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  return element;
};

/** One content item, or nothing for an empty text or an item this script doesn't know. */
const drawItem = (doc: Document, item: TPopupItemView, onClick: () => void): Element | null => {
  switch (item.type) {
    case "image": {
      if (!item.url) return null;
      const image = createElement(doc, "img", `${POPUP_ROOT_CLASS}-image`);
      image.src = item.url;
      image.alt = item.alt;
      image.decoding = "async";
      image.dataset.width = item.width;
      return image;
    }
    case "headline": {
      if (!item.text.trim()) return null;
      const heading = createElement(doc, "h2", `${POPUP_ROOT_CLASS}-headline`);
      heading.textContent = item.text;
      return heading;
    }
    case "text":
      return item.runs.some(({ text }) => text.trim()) ? drawText(doc, item) : null;
    case "survey": {
      const slot = createElement(doc, "slot");
      slot.name = POPUP_SURVEY_SLOT;
      return slot;
    }
    case "button": {
      const button = drawButton(doc, `${POPUP_ROOT_CLASS}-button`, onClick);
      button.textContent = item.label;
      return button;
    }
    default:
      // `getPopupView` skips a Pop-up with an item it doesn't know; nothing is drawn as another item.
      return null;
  }
};

/** A Section: its photo (decorative, behind), then its content with the items in order. */
const drawSection = (doc: Document, section: TPopupSectionView, onClick: () => void): HTMLElement => {
  const element = createElement(doc, "div", `${POPUP_ROOT_CLASS}-section`);
  element.dataset.position = section.contentPosition;
  if (section.background.type === "photo" && section.background.url) {
    const photo = createElement(doc, "img");
    photo.src = section.background.url;
    photo.alt = "";
    photo.decoding = "async";
    element.append(photo);
  }
  const content = createElement(doc, "div", `${POPUP_ROOT_CLASS}-content`);
  const contentColors = toColors(section.contentBackground);
  if (contentColors) content.dataset.background = "";
  // What the content sits on: its own background, else the Section's. One that looks the same in dark
  // keeps the light text colours (see `popupCss`).
  const { background } = section;
  const surface = contentColors ?? (background.type === "color" ? toColors(background.color) : null);
  if (surface ? surface[0] === surface[1] : background.type === "photo") content.dataset.appearance = "light";
  for (const item of section.items) {
    const drawn = drawItem(doc, item, onClick);
    if (drawn) content.append(drawn);
  }
  element.append(content);
  return element;
};

/**
 * The dialog: the X first (so it is the first stop for Tab), then the Sections in a box that scrolls.
 * Named by its first Headline, else by its accessible name.
 */
const drawDialog = (
  doc: Document,
  view: TPopupView,
  { onClick, onClose, appearance = "light" }: TRenderPopupOptions
): HTMLElement => {
  const dialog = createElement(doc, "div", POPUP_ROOT_CLASS);
  dialog.setAttribute("role", "dialog");
  if (view.style.overlay !== null) dialog.setAttribute("aria-modal", "true");
  // Focusable by script only: it takes the focus when the Pop-up opens, so a screen reader announces it.
  dialog.tabIndex = -1;
  // The dark palette and the Pop-up's dark CSS key on it, as on `#fbjs`.
  dialog.dataset.appearance = appearance;

  const dismiss = drawButton(doc, `${POPUP_ROOT_CLASS}-dismiss`, () => onClose("dismiss"));
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty label falls back too
  dismiss.setAttribute("aria-label", view.closeLabel || DEFAULT_CLOSE_LABEL);
  dismiss.append(drawIcon(doc, "M18 6 6 18M6 6l12 12", { width: "16", height: "16" }));

  const body = createElement(doc, "div");
  body.append(...view.sections.map((section) => drawSection(doc, section, onClick)));

  const heading = body.querySelector(`.${POPUP_ROOT_CLASS}-headline`);
  if (heading) {
    heading.id = `${POPUP_ROOT_CLASS}-name`;
    dialog.setAttribute("aria-labelledby", heading.id);
  } else if (view.accessibleName) {
    dialog.setAttribute("aria-label", view.accessibleName);
  }

  dialog.append(dismiss, body);
  return dialog;
};

/**
 * Moves focus into the dialog and, until the returned function runs, listens on the page: Esc closes
 * while focus is in the Pop-up, or lost behind a modal one; not while it is in the page behind a
 * non-modal one, nor in a survey dropdown drawn outside the Pop-up, which closes on its own. Behind a
 * backdrop, Tab and Shift+Tab wrap around at the ends, and focus that lands on the page (its own script,
 * a click that missed) comes back to the dialog; Formbricks' own parts keep theirs: a survey's dropdown
 * drawn outside the Pop-up (in its own `#fbjs` root) and other creatives. The returned function gives
 * focus back to where it was when it was in the Pop-up (or nowhere).
 */
const holdFocus = (
  doc: Document,
  dialog: HTMLElement,
  isInside: (element: Element | null) => boolean,
  isModal: boolean,
  onClose: TRenderPopupOptions["onClose"]
): ((takeOff: () => void) => void) => {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    const focused = getFocused(doc);
    const isHere = isInside(focused) || (isModal && !focused);
    if (event.key === "Escape" && isHere) {
      onClose("escape");
      return;
    }
    if (event.key !== "Tab" || !isModal || !isHere) return;

    const tabbables = getTabbables(dialog);
    const index = tabbables.indexOf(focused as HTMLElement);
    const isLost = !focused || focused === dialog;
    let next: HTMLElement | undefined;
    if (tabbables.length === 0) next = dialog;
    else if (event.shiftKey) next = isLost || index === 0 ? tabbables[tabbables.length - 1] : undefined;
    else next = !focused || index === tabbables.length - 1 ? tabbables[0] : undefined;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target as Element | null;
    if (
      target &&
      target !== doc.body &&
      !isInside(target) &&
      !target.closest("#fbjs,[data-formbricks-creative]")
    ) {
      dialog.focus({ preventScroll: true });
    }
  };

  const previous = getFocused(doc);
  doc.addEventListener("keydown", onKeyDown);
  if (isModal) doc.addEventListener("focusin", onFocusIn);
  dialog.focus({ preventScroll: true });

  return (takeOff) => {
    doc.removeEventListener("keydown", onKeyDown);
    doc.removeEventListener("focusin", onFocusIn);
    const focused = getFocused(doc);
    const hadFocus = !focused || isInside(focused);
    takeOff();
    if (hadFocus && previous instanceof HTMLElement && previous.isConnected) {
      previous.focus({ preventScroll: true });
    }
  };
};

/**
 * Draws a Pop-up into its own shadow root at the end of `root` (default `<body>`), visible at once: a
 * shell that waits for the images first loads them before (`loadPopupImages`). `:host { all: initial }`
 * keeps the page's styles out and only the Pop-up's own CSS enters; no `style` attribute and no markup
 * is ever parsed.
 *
 * A dialog named by its first Headline, else by its accessible name. With a backdrop it is modal: focus
 * moves in, stays in (across the shadow tree and the slotted survey) and goes back on `remove`, the page
 * behind takes no clicks, and a click on the backdrop closes when `closeOnClickOutside` is on. Without
 * one, focus moves in but is not held and the page stays usable. Esc (while focus is in the Pop-up, or
 * lost behind a modal one) and the X always close. The page's scrolling is never locked.
 */
export const renderPopup = (view: TPopupView, options: TRenderPopupOptions): TPopupHandle => {
  const { onClose, nonce, root, device, preview = false } = options;
  const parent = root ?? document.body;
  const doc = parent.ownerDocument;
  const isModal = view.style.overlay !== null;

  const host = createElement(doc, "div");
  host.dataset.formbricksCreative = view.id;
  const shadow = host.attachShadow({ mode: "open" });

  // oxlint-disable-next-line formbricks/restricted-syntax -- the nonce is set on the next line
  const style = doc.createElement("style");
  if (nonce) style.setAttribute("nonce", nonce);
  style.textContent = popupCss(view, device, preview);

  const layer = createElement(doc, "div", "fb-creative-layer");
  layer.dataset.modal = String(isModal);
  if (isModal) {
    const backdrop = createElement(doc, "div", "fb-creative-backdrop");
    if (view.closeOnClickOutside) backdrop.addEventListener("click", () => onClose("backdrop"));
    layer.append(backdrop);
  }
  const dialog = drawDialog(doc, view, options);
  layer.append(dialog);
  shadow.append(style, layer);
  parent.append(host);

  const isInside = (element: Element | null): boolean =>
    !!element && (host.contains(element) || shadow.contains(element));
  const release = preview ? null : holdFocus(doc, dialog, isInside, isModal, onClose);
  const takeOff = (): void => host.remove();

  let isRemoved = false;
  return {
    host,
    remove: () => {
      if (isRemoved) return;
      isRemoved = true;
      if (release) release(takeOff);
      else takeOff();
    },
  };
};
