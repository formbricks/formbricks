import { POPUP_ROOT_CLASS, popupContentFillsSection, popupCss, toColors } from "./popup-css";
import { holdFocus, markOverflow } from "./popup-focus";
import { drawButton, drawIcon, drawMessage } from "./render";
import type { TPopupItemView, TPopupSectionView, TPopupView } from "./types";

/**
 * Draws a Pop-up (ADR 0005, 0107): a dialog over an optional backdrop, built from Sections that hold
 * content items, in its own shadow root. Kept out of the old script's bundle: only the web shell and the
 * editor preview import it (ADR 0108).
 */

export {
  POPUP_CLASS_NAMES,
  POPUP_ROOT_CLASS,
  getPopupImageWidth,
  popupContentFillsSection,
} from "./popup-css";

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
   * Redraws the Pop-up's own texts, its name, `lang` and the X's name from a view of the same Pop-up in
   * another language (the survey inside switched to it), keeping the survey and the scroll position.
   * Absent from a drawing file older than the shell (ADR 0110): the texts then stay as they are.
   */
  update?: (view: TPopupView) => void;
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

/** What a failed image can leave empty: its content, then its Section. */
const EMPTIED = `.${POPUP_ROOT_CLASS}-content,.${POPUP_ROOT_CLASS}-section`;

/** Marks a Section whose photo is all it shows, so the photo sizes it (`popupCss`). */
const markPhotoOnly = (section: HTMLElement): void => {
  section.dataset.photoOnly = "";
};

/** Content or a Section with nothing to show: no children, or only empty content (a photo-only Section's). */
const isEmptied = (element: Element): boolean =>
  element.matches(EMPTIED) && Array.from(element.children).every(isEmptied);

/**
 * An image. One that fails to load (a file deleted after publishing, a CDN error) is taken off, so no
 * broken-image box or alt text is left behind, and so is content it leaves empty, with its spacing, and a
 * Section left with nothing to show: the next Section then is the first or last one, and keeps clear of
 * the X and the rounded corners. A Section photo leaves its frame colour.
 */
const drawImage = (doc: Document, url: string, alt: string, className?: string): HTMLImageElement => {
  const image = createElement(doc, "img", className);
  image.onerror = () => {
    let emptied = image.parentElement;
    image.remove();
    while (emptied && isEmptied(emptied)) {
      const parent: HTMLElement | null = emptied.parentElement;
      emptied.remove();
      emptied = parent;
    }
    // Content gone from a Section that keeps its photo: the photo is all it shows now.
    if (emptied?.matches(`.${POPUP_ROOT_CLASS}-section`) && emptied.firstElementChild?.localName === "img") {
      markPhotoOnly(emptied);
    }
  };
  image.src = url;
  image.alt = alt;
  image.decoding = "async";
  return image;
};

/**
 * One content item, or nothing for an empty text. An item this script doesn't know throws: a drawing file
 * older than the shell (ADR 0110) skips the whole Pop-up rather than show it with a piece missing.
 */
const drawItem = (doc: Document, item: TPopupItemView, onClick: () => void): Element | null => {
  switch (item.type) {
    case "image": {
      if (!item.url) return null;
      const image = drawImage(doc, item.url, item.alt, `${POPUP_ROOT_CLASS}-image`);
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
      throw new TypeError(`Unknown Pop-up item "${(item as { type: string }).type}"`);
  }
};

/** A Section's photo, behind its content; with no content it is all the Section shows. */
const drawSectionPhoto = (
  doc: Document,
  element: HTMLElement,
  section: TPopupSectionView,
  hasContent: boolean
): void => {
  if (section.background.type !== "photo" || !section.background.url) return;
  element.prepend(drawImage(doc, section.background.url, ""));
  if (!hasContent) markPhotoOnly(element);
};

/**
 * A Section: its photo (decorative, behind), then its content with the items in order. One without a
 * background is `data-plain`, so two of them in a row share the space between them, and one with only a photo
 * `data-photo-only`. One whose content takes
 * its full width on desktop is `data-fill` (`popupContentFillsSection`). `data-index` keys its
 * colours (`popupCss`), so they stay on it when a Section before it is taken off (`drawImage`).
 */
const drawSection = (
  doc: Document,
  section: TPopupSectionView,
  index: number,
  onClick: () => void
): HTMLElement => {
  // A background this script doesn't know skips the Pop-up too, as an unknown item does (`drawItem`).
  const { type } = section.background as { type: string };
  if (type !== "none" && type !== "color" && type !== "photo") {
    throw new TypeError(`Unknown Pop-up Section background "${type}"`);
  }
  const element = createElement(doc, "div", `${POPUP_ROOT_CLASS}-section`);
  element.dataset.index = `${index}`;
  element.dataset.position = section.contentPosition;
  if (popupContentFillsSection(section)) element.dataset.fill = "";
  if (section.background.type === "none") element.dataset.plain = "";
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
  drawSectionPhoto(doc, element, section, content.childElementCount > 0);
  return element;
};

/**
 * Fills the dialog with a view's texts: its Sections, its name (its first Headline, else its accessible
 * name), its `lang` and the X's name. On opening, and again for a view in another language (`update`).
 */
const fillDialog = (doc: Document, dialog: HTMLElement, view: TPopupView, onClick: () => void): void => {
  const [dismiss, body] = Array.from(dialog.children) as HTMLElement[];
  if (view.language) dialog.lang = view.language;
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty label falls back too
  dismiss.setAttribute("aria-label", view.closeLabel || DEFAULT_CLOSE_LABEL);
  const { scrollTop } = body;
  body.replaceChildren(...view.sections.map((section, index) => drawSection(doc, section, index, onClick)));
  body.scrollTop = scrollTop;

  const heading = body.querySelector(`.${POPUP_ROOT_CLASS}-headline`);
  dialog.removeAttribute("aria-label");
  if (heading) {
    heading.id = `${POPUP_ROOT_CLASS}-name`;
    dialog.setAttribute("aria-labelledby", heading.id);
  } else {
    dialog.removeAttribute("aria-labelledby");
    if (view.accessibleName) dialog.setAttribute("aria-label", view.accessibleName);
  }
};

/**
 * The dialog: the X first (so it is the first stop for Tab), then the Sections in a box that scrolls,
 * which takes the dialog's name while it overflows (`markOverflow`). Its direction follows its texts
 * (`dir="auto"`), never the page's: Left and Right stay where the author put them.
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

  const dismiss = drawButton(doc, `${POPUP_ROOT_CLASS}-dismiss`, () => onClose("dismiss"));
  dismiss.append(drawIcon(doc, "M18 6 6 18M6 6l12 12", { width: "16", height: "16" }));
  dialog.append(dismiss, createElement(doc, "div"));
  fillDialog(doc, dialog, view, onClick);
  return dialog;
};

/**
 * Where the shown dialog's top sits (`renderPopup`): where it already is, moved up only as far as it must
 * to fit (`room`, the lowest top that keeps its bottom in view), and never above the margin (`space`). So
 * it doesn't re-centre as the survey changes cards, and a dialog taller than the room sits at the margin.
 */
export const getAnchoredTop = (top: number, space: number, room: number): number =>
  Math.max(space, Math.min(top, room));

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

  // Sizes change after the Pop-up opens (its survey's cards, late images, the viewport): the box that
  // scrolls is marked again. On a site, once the visitor first presses or types in it, the dialog keeps
  // its top where it was then, moving up only as far as it must to stay in view, rather than re-centring
  // under them on every survey card. Until then it re-centres, so a photo or survey that loads late
  // doesn't leave it low. The margin is set through the CSSOM, which a strict CSP allows.
  const body = dialog.lastElementChild as HTMLElement;
  let top = -1;
  let isInUse = false;
  const fit = (): void => {
    markOverflow(body);
    if (preview || !isInUse) return;
    const space = Number.parseFloat(doc.defaultView?.getComputedStyle(layer).paddingTop ?? "0");
    if (top < 0) top = dialog.offsetTop;
    top = getAnchoredTop(top, space, layer.clientHeight - space - dialog.offsetHeight);
    layer.dataset.anchored = "";
    dialog.style.marginTop = `${(top - space).toString()}px`;
  };
  const startUse = (): void => {
    if (isInUse) return;
    isInUse = true;
    fit();
  };
  // Not focus: the Pop-up takes it as it opens.
  dialog.addEventListener("pointerdown", startUse, { capture: true });
  dialog.addEventListener("keydown", startUse, { capture: true });
  const Observer = doc.defaultView?.ResizeObserver;
  const observer = Observer ? new Observer(fit) : null;
  const watch = (): void => {
    observer?.disconnect();
    for (const element of [layer, dialog, ...Array.from(body.children)]) observer?.observe(element);
  };
  watch();
  // Scrolling marks the box once a frame at most: the cue reads the layout to find the Section at its edge.
  let frame = 0;
  const onScroll = (): void => {
    const win = doc.defaultView;
    if (!win) {
      markOverflow(body);
      return;
    }
    frame ||= win.requestAnimationFrame(() => {
      frame = 0;
      markOverflow(body);
    });
  };
  body.addEventListener("scroll", onScroll, { passive: true });
  const takeOff = (): void => {
    observer?.disconnect();
    host.remove();
  };

  let isRemoved = false;
  return {
    host,
    remove: () => {
      if (isRemoved) return;
      isRemoved = true;
      if (release) release(takeOff);
      else takeOff();
    },
    update: (next) => {
      if (isRemoved) return;
      fillDialog(doc, dialog, next, options.onClick);
      watch();
      markOverflow(body);
    },
  };
};
