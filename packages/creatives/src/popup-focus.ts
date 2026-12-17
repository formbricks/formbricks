/**
 * How a Pop-up holds the visitor's focus (`renderPopup`): across its shadow tree and the survey assigned
 * to its slot, which stays in the page's DOM (ADR 0107).
 */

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

/**
 * The box that scrolls, while it overflows: a Tab stop, so a keyboard can scroll a long Pop-up with nothing
 * to focus further down (WCAG 2.1.1), a group named as the dialog, so that stop is announced (only then:
 * otherwise the name would be read twice), and `data-more` while there is more below, for the cue at its
 * bottom edge, with the colour of the Section there as `--fb-more`. The survey and the images change its
 * height after the Pop-up opens, so `renderPopup` calls it as sizes change and as it scrolls.
 */
export const markOverflow = (scroller: HTMLElement): void => {
  const overflows = scroller.scrollHeight > scroller.clientHeight;
  scroller.tabIndex = overflows ? 0 : -1;
  const more = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
  scroller.toggleAttribute("data-more", more);
  const edge = scroller.getBoundingClientRect().bottom;
  const atEdge = more
    ? Array.from(scroller.children).find((section) => section.getBoundingClientRect().bottom >= edge)
    : undefined;
  const color = atEdge ? scroller.ownerDocument.defaultView?.getComputedStyle(atEdge).color : undefined;
  if (color) scroller.style.setProperty("--fb-more", color);
  else scroller.style.removeProperty("--fb-more");
  for (const name of ["role", "aria-labelledby", "aria-label"]) {
    const value = name === "role" ? "group" : scroller.parentElement?.getAttribute(name);
    if (overflows && value) scroller.setAttribute(name, value);
    else scroller.removeAttribute(name);
  }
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
export const holdFocus = (
  doc: Document,
  dialog: HTMLElement,
  isInside: (element: Element | null) => boolean,
  isModal: boolean,
  onClose: (reason: "escape") => void
): ((takeOff: () => void) => void) => {
  const scroller = dialog.lastElementChild as HTMLElement;
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    const focused = getFocused(doc);
    const isHere = isInside(focused) || (isModal && !focused);
    if (event.key === "Escape" && isHere) {
      onClose("escape");
      return;
    }
    if (event.key !== "Tab") return;
    // Checked again as Tab is pressed, where the browser can't tell the Pop-up of a size change.
    markOverflow(scroller);
    if (!isModal || !isHere) return;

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
