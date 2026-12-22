import { afterEach, beforeEach, vi } from "vitest";

/**
 * A real DOM environment, so these exercise the accessors rather than a mock of them. Each test sets
 * the runtime it wants and restores it afterwards, because a leaked `window.innerWidth` would make
 * the freeze test pass for the wrong reason.
 *
 * happy-dom refuses a cross-origin `replaceState`, so everything runs on the document's own origin.
 */
export const ORIGIN = "http://localhost:3000";

export const setLocation = (pathAndQuery: string): void => {
  window.history.replaceState({}, "", `${ORIGIN}${pathAndQuery}`);
};

export const setDimension = (key: "innerWidth" | "innerHeight", value: unknown): void => {
  Object.defineProperty(window, key, { value, configurable: true, writable: true });
};

const setScreen = (width: number, height: number): void => {
  Object.defineProperty(window, "screen", {
    value: { width, height },
    configurable: true,
    writable: true,
  });
};

export const setReferrer = (value: string): void => {
  Object.defineProperty(document, "referrer", { value, configurable: true });
};

export const setLanguage = (value: unknown): void => {
  Object.defineProperty(navigator, "language", { value, configurable: true });
};

let originalScreen: PropertyDescriptor | undefined;
let originalLanguage: PropertyDescriptor | undefined;
let originalIntl: typeof Intl;

beforeEach(() => {
  originalScreen = Object.getOwnPropertyDescriptor(window, "screen");
  originalLanguage = Object.getOwnPropertyDescriptor(navigator, "language");
  originalIntl = globalThis.Intl;
  setLocation("/pricing");
  setScreen(2560, 1440);
  setDimension("innerWidth", 1280);
  setDimension("innerHeight", 800);
  setReferrer("");
  setLanguage("en-GB");
});

afterEach(() => {
  if (originalScreen) Object.defineProperty(window, "screen", originalScreen);
  // `language` is a prototype getter until a test shadows it, so putting the descriptor back is
  // not enough — the own property has to go, or the next test inherits this one's value.
  if (originalLanguage) Object.defineProperty(navigator, "language", originalLanguage);
  else Reflect.deleteProperty(navigator, "language");
  globalThis.Intl = originalIntl;
  vi.restoreAllMocks();
});
