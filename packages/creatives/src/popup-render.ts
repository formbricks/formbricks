import { POPUP_CLASS_NAMES, POPUP_ROOT_CLASS, popupCss, toColors } from "./popup-css";
import { holdFocus } from "./popup-focus";
import { drawButton, drawIcon, drawMessage } from "./render";
import type { TPopupItemView, TPopupSectionView, TPopupView } from "./types";

/**
 * Draws a Pop-up (ADR 0005, 0106): a dialog over an optional backdrop, built from Sections that hold
 * content items, in its own shadow root. Kept out of the old script's bundle: only the web shell and the
 * editor preview import it (ADR 0107).
 */

export { POPUP_CLASS_NAMES, POPUP_ROOT_CLASS };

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

const DEFAULT_CLOSE_LABEL = "Close";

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
      if (item.logo) image.dataset.logo = "";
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
  for (const item of section.items) {
    const drawn = drawItem(doc, item, onClick);
    if (drawn) content.append(drawn);
  }
  // A content background shows only behind items: an empty Section draws no empty card.
  const contentColors = content.childElementCount > 0 ? toColors(section.contentBackground) : null;
  if (contentColors) content.dataset.background = "";
  // What the content sits on: its own background, else the Section's. One that looks the same in dark
  // keeps the light text colours (see `popupCss`).
  const { background } = section;
  const surface = contentColors ?? (background.type === "color" ? toColors(background.color) : null);
  if (surface ? surface[0] === surface[1] : background.type === "photo") content.dataset.appearance = "light";
  element.append(content);
  return element;
};

/**
 * The dialog: the X first (so it is the first stop for Tab), then the Sections in a box that scrolls.
 * Named by its first Headline, else by its accessible name; the box that scrolls carries the same name,
 * since it becomes a Tab stop while it overflows (see `holdFocus`). Its `lang` is the language its texts
 * are in, and its direction follows them (`dir="auto"`), never the page's: Left and Right stay where the
 * author put them.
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
  dialog.dir = "auto";
  if (view.language) dialog.lang = view.language;

  const dismiss = drawButton(doc, `${POPUP_ROOT_CLASS}-dismiss`, () => onClose("dismiss"));
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty label falls back too
  dismiss.setAttribute("aria-label", view.closeLabel || DEFAULT_CLOSE_LABEL);
  dismiss.append(drawIcon(doc, "M18 6 6 18M6 6l12 12", { width: "16", height: "16" }));

  const body = createElement(doc, "div");
  body.setAttribute("role", "group");
  body.append(...view.sections.map((section) => drawSection(doc, section, onClick)));

  const heading = body.querySelector(`.${POPUP_ROOT_CLASS}-headline`);
  if (heading) heading.id = `${POPUP_ROOT_CLASS}-name`;
  for (const named of [dialog, body]) {
    if (heading) named.setAttribute("aria-labelledby", heading.id);
    else if (view.accessibleName) named.setAttribute("aria-label", view.accessibleName);
  }

  dialog.append(dismiss, body);
  return dialog;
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
