import type { TClickAction, TWebCommandArgs } from "@formbricks/sdk-core/web";

/**
 * The browser half of no-code actions (click, exit intent, 50 % scroll), moved from the old JS Core's
 * `lib/survey/no-code-action.ts`. The shell listens and answers "does this element match?"; SDK Core
 * checks each action's URL filters and tracks it (`noCodeAction`).
 */

type TNoCodeEvent = TWebCommandArgs["noCodeAction"];

let report: ((event: TNoCodeEvent) => void) | null = null;
let clickActions: TClickAction[] = [];

/** The click actions' selectors, from SDK Core whenever the workspace state changes. */
export const setClickActions = (actions: TClickAction[]): void => {
  clickActions = actions;
};

const matchesSelector = (element: Element, selector: string): boolean => {
  try {
    return element.matches(selector);
  } catch {
    // An invalid selector matches nothing.
    return false;
  }
};

const closest = (element: Element, selector: string): Element | null => {
  try {
    return element.closest(selector);
  } catch {
    return null;
  }
};

/**
 * Whether a click on `target` is this action's. With a CSS selector the click may land on something
 * inside the element (an `<svg>` or `<span>` in a `<button class="my-btn">`), so the nearest ancestor
 * that matches counts. The inner HTML is compared on that element, not on the raw click target.
 */
export const matchesClickAction = (target: Element, { cssSelector, innerHtml }: TClickAction): boolean => {
  if (!cssSelector && !innerHtml) return false;
  let element: Element = target;
  if (cssSelector && !matchesSelector(target, cssSelector)) {
    const ancestor = closest(target, cssSelector);
    if (!ancestor) return false;
    element = ancestor;
  }
  return !innerHtml || element.innerHTML === innerHtml;
};

const handleClick = (event: MouseEvent): void => {
  if (!(event.target instanceof Element)) return;
  const { target } = event;
  const actionNames = clickActions
    .filter((action) => matchesClickAction(target, action))
    .map(({ name }) => name);
  if (actionNames.length > 0) report?.({ kind: "click", actionNames });
};

// Exit intent: the pointer leaves the page through its top edge. Added to and removed from the same
// element: the old JS Core added it on `body` and removed it from `document`, so it was never removed.
let exitIntentTarget: HTMLElement | null = null;

const handleExitIntent = (event: MouseEvent): void => {
  if (event.clientY <= 0) report?.({ kind: "exitIntent" });
};

// 50 % scroll: once per trip down the page; scrolling back to the top arms it again.
let hasScrolledHalfway = false;

const handleScroll = (): void => {
  const scrollPosition = window.scrollY;
  const scrollable = document.documentElement.scrollHeight - window.innerHeight;
  if (scrollPosition === 0) hasScrolledHalfway = false;
  if (hasScrolledHalfway || scrollable <= 0 || scrollPosition / scrollable < 0.5) return;
  hasScrolledHalfway = true;
  report?.({ kind: "fiftyPercentScroll" });
};

const addScrollListener = (): void => {
  window.addEventListener("scroll", handleScroll, { passive: true });
};

/** Starts listening, once per page. `onEvent` gets each click, exit intent and 50 % scroll. */
export const addNoCodeListeners = (onEvent: (event: TNoCodeEvent) => void): void => {
  if (report) return;
  report = onEvent;
  document.addEventListener("click", handleClick);
  exitIntentTarget = document.body;
  exitIntentTarget.addEventListener("mouseleave", handleExitIntent);
  // Scrolling while the page still loads (a restored scroll position) is not the visitor's.
  if (document.readyState === "complete") addScrollListener();
  else window.addEventListener("load", addScrollListener, { once: true });
};

export const removeNoCodeListeners = (): void => {
  if (!report) return;
  report = null;
  document.removeEventListener("click", handleClick);
  exitIntentTarget?.removeEventListener("mouseleave", handleExitIntent);
  exitIntentTarget = null;
  window.removeEventListener("load", addScrollListener);
  window.removeEventListener("scroll", handleScroll);
  hasScrolledHalfway = false;
};
