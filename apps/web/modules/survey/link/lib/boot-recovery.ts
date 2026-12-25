/**
 * Recovery for a link survey page that crashes before React is running (ENG-7616).
 *
 * A Next.js chunk that arrives as HTML or cut off (ENG-6628), or a throw from Next's own bootstrap,
 * leaves `/s/` dead: the route's error boundaries are client components, so they need the React that
 * never started. The watchdog below works without React. The root layout inlines it first in `<body>`
 * (like the Sentry config script), so it is listening before any of Next's async chunks can run; a script
 * in the `/s/` layout would stream too late to hear a chunk that runs from the cache. On any other path it
 * returns at once.
 *
 * - It acts on an `error` (heard in the capture phase, so a `<script>` that fails to load counts as well as
 *   one that fails to parse) or an `unhandledrejection`, and only before the page has booted.
 *   It never runs a timer of its own, so a slow page with no error is left alone.
 * - It waits `BOOT_GRACE_MS` first, so an error the survey survives (a browser extension's, say) changes
 *   nothing.
 * - The first time it re-fetches the page's Next.js scripts past the HTTP cache and reloads. A
 *   `sessionStorage` flag scoped to the page path (one flag for every `/i/` page and one for every
 *   `/preview/` page, whose path is a token that stays out of storage) keeps that to one reload; the second failure shows the
 *   server-rendered "couldn't load" message instead. Without `sessionStorage` a reload could not be
 *   bounded, so it goes straight to the message.
 *
 * The `/s/` layout renders the other half: the hidden message, and the marker that calls
 * `markLinkSurveyBooted` once React has mounted the layout. Marking from the layout rather than the
 * survey wrapper covers every `/s/` page (PIN, email verification, closed survey), not only the survey.
 */

/** The `window` property that says the page has booted. */
export const LINK_SURVEY_BOOTED_FLAG = "__formbricksLinkSurveyBooted";

/** The id of the server-rendered, hidden "couldn't load" message the watchdog reveals. */
export const BOOT_FAILED_MESSAGE_ID = "formbricks-link-survey-boot-failed";

/** How long an error may stay unresolved before the page counts as failed to boot. */
export const BOOT_GRACE_MS = 3000;

/** The longest the watchdog waits for the scripts to re-fetch before it reloads anyway. */
const REFETCH_TIMEOUT_MS = 5000;

/** The pages the watchdog guards: link surveys. */
const LINK_SURVEY_PATH_PREFIX = "/s/";

/**
 * Invite links and preview links, guarded too. Their path is a token, which never goes into the browser's
 * storage (ADR 0090), so all pages of one kind share one reload flag keyed by the prefix alone.
 */
const TOKEN_PATH_PREFIXES = ["/i/", "/preview/"];

const BOOT_RELOAD_STORAGE_PREFIX = "formbricks:link-survey-boot-reload:";

export const bootReloadStorageKey = (pathname: string): string =>
  `${BOOT_RELOAD_STORAGE_PREFIX}${TOKEN_PATH_PREFIXES.find((prefix) => pathname.startsWith(prefix)) ?? pathname}`;

/**
 * The watchdog, as the source of a function taking `window`. It is a string rather than a function's
 * `toString()` so no bundler or coverage transform can rewrite it into something that references helpers
 * the inline script does not have. Plain ES2017, no imports.
 */
export const BOOT_WATCHDOG_SOURCE = `function (w) {
  var path = w.location.pathname;
  var tokenPrefix = ${JSON.stringify(TOKEN_PATH_PREFIXES)}.filter(function (prefix) {
    return path.indexOf(prefix) === 0;
  })[0];
  if (!tokenPrefix && path.indexOf(${JSON.stringify(LINK_SURVEY_PATH_PREFIX)}) !== 0) return;
  var BOOTED = ${JSON.stringify(LINK_SURVEY_BOOTED_FLAG)};
  var MESSAGE_ID = ${JSON.stringify(BOOT_FAILED_MESSAGE_ID)};
  var KEY = ${JSON.stringify(BOOT_RELOAD_STORAGE_PREFIX)} + (tokenPrefix || path);
  var triggered = false;

  function booted() {
    return w[BOOTED] === true;
  }

  function getStorage() {
    try {
      return w.sessionStorage || null;
    } catch (e) {
      return null;
    }
  }

  function showMessage() {
    if (booted()) return;
    var message = w.document.getElementById(MESSAGE_ID);
    if (!message) {
      // The /s/ layout's markup can still be streaming: once the document has parsed it is there.
      if (w.document.readyState === "loading") {
        w.document.addEventListener("DOMContentLoaded", showMessage);
      }
      return;
    }
    message.hidden = false;
    var button = message.querySelector("button");
    if (button) {
      button.addEventListener("click", function () {
        w.location.reload();
      });
      button.focus();
    }
  }

  function reloadBypassingCache() {
    var scripts = w.document.querySelectorAll('script[src*="/_next/"]');
    var refetches = [];
    for (var i = 0; i < scripts.length; i++) {
      try {
        refetches.push(Promise.resolve(w.fetch(scripts[i].src, { cache: "reload" })).catch(function () {}));
      } catch (e) {}
    }
    var timeout = new Promise(function (resolve) {
      w.setTimeout(resolve, ${REFETCH_TIMEOUT_MS});
    });
    Promise.race([Promise.all(refetches), timeout]).then(function () {
      // The page can still boot while its scripts re-fetch; a working survey is never reloaded.
      if (!booted()) w.location.reload();
    });
  }

  function recover() {
    if (booted()) {
      triggered = false;
      return;
    }
    var storage = getStorage();
    var alreadyReloaded = true;
    try {
      if (storage && storage.getItem(KEY) !== "1") {
        storage.setItem(KEY, "1");
        alreadyReloaded = false;
      }
    } catch (e) {}
    if (alreadyReloaded) {
      showMessage();
    } else {
      reloadBypassingCache();
    }
  }

  function onError(event) {
    // In the capture phase \`error\` also reports images and stylesheets that failed to load: only a
    // script's failure, or a runtime error on the window itself, can keep the page from booting.
    var target = event && event.target;
    if (target && target !== w && target.tagName && target.tagName !== "SCRIPT") return;
    if (triggered || booted()) return;
    triggered = true;
    w.setTimeout(recover, ${BOOT_GRACE_MS});
  }

  w.addEventListener("error", onError, true);
  w.addEventListener("unhandledrejection", onError);
}`;

/** The inline script the layout renders: the watchdog, started on the page's `window`. */
export const BOOT_WATCHDOG_SCRIPT = `(${BOOT_WATCHDOG_SOURCE})(window);`;

/** Marks the page as booted and clears its reload flag. */
export const markLinkSurveyBooted = (win: Window): void => {
  (win as unknown as Record<string, unknown>)[LINK_SURVEY_BOOTED_FLAG] = true;
  try {
    win.sessionStorage.removeItem(bootReloadStorageKey(win.location.pathname));
  } catch {
    // Storage is blocked (some embeds): there is no flag to clear.
  }
};
