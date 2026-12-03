/**
 * Who owns `window.formbricks` when a page loads both the web shell and the old JS Core
 * (`/js/formbricks.umd.cjs`). The web shell wins when it can, and two copies never run together (ADR 0067).
 * The old JS Core always assigns `window.formbricks` (its own code and its UMD wrapper both do) and has no
 * way to stop, so:
 *
 * - **Web shell first:** it makes `formbricks` a property whose setter ignores every later write, with a
 *   warning. The old script's assignments do nothing, so its methods are never reached.
 * - **Old JS Core (or another web shell) first:** it may already be set up and running, so the web shell
 *   warns and does nothing at all: no SDK Core, no storage read, no request.
 *
 * - **The page holds `formbricks` itself** (a top-level `var formbricks` makes a property that can't be
 *   redefined): the web shell warns and does nothing at all, as when another script was first.
 *
 * Setter writes never throw, not even from strict-mode code: the setter accepts them and ignores them.
 */

const OTHER_SCRIPT_FIRST =
  "🧱 Formbricks - Warning: another Formbricks script already runs on this page, so this one (/js/sdk/web.umd.cjs) does nothing. Load only one Formbricks script.";
const PAGE_OWNS_GLOBAL =
  "🧱 Formbricks - Warning: the page's own window.formbricks can't be replaced, so /js/sdk/web.umd.cjs does nothing.";
const OTHER_SCRIPT_LATER =
  "🧱 Formbricks - Warning: another Formbricks script tried to replace window.formbricks. The web shell keeps running and ignores it. Load only one Formbricks script.";

/** What the page's global object holds under `formbricks`; `unknown` because any script may have set it. */
type TGlobalTarget = Record<string, unknown>;

/**
 * Whether `value` is a Formbricks SDK. Not just "is set": an element with `id="formbricks"` also shows up
 * as `window.formbricks`, and that page still needs its surveys.
 */
const isFormbricksSdk = (value: unknown): boolean =>
  typeof value === "object" && value !== null && typeof (value as { setup?: unknown }).setup === "function";

/**
 * Returns the `formbricks` this page should use. When another script got there first, that one, and
 * `createApi` is never called. Otherwise the web shell's own, from `createApi`, locked in place.
 */
export const claimFormbricksGlobal = <T extends object>(
  target: TGlobalTarget,
  createApi: () => T
): unknown => {
  const existing = target.formbricks;
  if (isFormbricksSdk(existing)) {
    console.warn(OTHER_SCRIPT_FIRST);
    return existing;
  }

  // The property is claimed before the API is built, so a page that won't give it up gets nothing started.
  let api: T | undefined = undefined;
  let hasWarned = false;
  try {
    Object.defineProperty(target, "formbricks", {
      configurable: false,
      enumerable: true,
      get: () => api,
      set: (value: unknown) => {
        // This file's own UMD wrapper assigns the same object once more; that is no conflict.
        if (value === api || hasWarned) return;
        hasWarned = true;
        console.warn(OTHER_SCRIPT_LATER);
      },
    });
  } catch {
    console.warn(PAGE_OWNS_GLOBAL);
    return existing;
  }
  api = createApi();
  return api;
};
