import { CSP_BROWSER_STATE_KEY } from "./browser-state";

/**
 * Violations kept per disposition until the reporter starts, so what is only reported cannot crowd out what was
 * blocked. A page without Sentry never reads them, so it stays small.
 */
export const MAX_QUEUED_VIOLATIONS = 20;

// Vendor scripts our own code loads. One ending in `/` allows what is below it: hosts that only serve the
// vendor's SDK, whose loaders bring in versioned files. The others allow that one file, since the rest of
// google.com/recaptcha and cal.com serves scripts we never load.
const VENDOR_SCRIPTS = [
  "https://js.stripe.com/",
  "https://chat.cdn-plain.com/",
  "https://challenges.cloudflare.com/turnstile/",
  "https://www.google.com/recaptcha/api.js",
  "https://www.gstatic.com/recaptcha/",
  "https://cal.com/embed.js",
];

export interface TTrustedScriptConfig {
  /** Next's `basePath`, empty when the app is served from the root. */
  basePath: string;
  /** Where the build's chunks are served from (ASSET_PREFIX_URL), when not this origin. */
  assetPrefixUrl?: string;
  /** PostHog project whose remote config the app loads, when analytics are on. */
  posthogKey?: string;
  /** The Formbricks instance whose SDK the app runs, when one is configured. */
  formbricksAppUrl?: string;
}

/** As the browser spells it (lowercase host, no default port), since the policy compares strings. */
const normalizeBaseUrl = (value: string): string =>
  (URL.canParse(value) ? new URL(value).href : value).replace(/\/$/, "");

/**
 * Where scripts may load from: a folder when it ends in `/`, else one file. One starting with `/` is on the
 * page's own origin, where only the build's output counts: `/storage` serves files that users upload.
 */
export const getTrustedScripts = ({
  basePath,
  assetPrefixUrl,
  posthogKey,
  formbricksAppUrl,
}: TTrustedScriptConfig): string[] => [
  `${basePath}/_next/static/`,
  `${basePath}/js/`,
  // PostHog behind our proxy: its bundles, and its remote config
  `${basePath}/ingest/static/`,
  ...(posthogKey ? [`${basePath}/ingest/array/${posthogKey}/`] : []),
  ...(assetPrefixUrl ? [`${normalizeBaseUrl(assetPrefixUrl)}/_next/static/`] : []),
  ...(formbricksAppUrl ? [`${normalizeBaseUrl(formbricksAppUrl)}/js/`] : []),
  ...VENDOR_SCRIPTS,
];

/**
 * Runs first in `<body>`, as plain ES5 because nothing compiles it. A cached chunk from `<head>` can still
 * run before it, which has to change before Trusted Types are enforced.
 *
 * It queues CSP violations for the reporter, and creates the Trusted Types `default` policy: the browser
 * hands that policy every plain string about to reach a script or HTML sink. Next's Turbopack loader sets
 * chunk URLs as plain strings (vercel/next.js#101261), so without the policy an enforced
 * `require-trusted-types-for` leaves the page blank.
 *
 * Returning `null` refuses the value. While the directive is report-only the browser reports the refusal
 * and still uses the original string, but it would also use a *changed* string, so the policy only ever
 * returns its input or `null`. It has no `createScript`, which refuses every string turned into code.
 */
const BOOTSTRAP_SOURCE = String.raw`function (w, trusted) {
  var key = ${JSON.stringify(CSP_BROWSER_STATE_KEY)};
  // Next's chunks are async and stand in <head>, so a cached one can run, and create the state, first.
  var state = (w[key] = w[key] || { queue: [] });

  w.document.addEventListener("securitypolicyviolation", function (event) {
    if (state.report) return state.report(event);
    var alike = state.queue.filter(function (queued) {
      return queued.disposition === event.disposition;
    });
    if (alike.length < ${MAX_QUEUED_VIOLATIONS}) state.queue.push(event);
  });

  if (!w.trustedTypes || !w.trustedTypes.createPolicy) return;

  function isTrustedScriptUrl(value, sink) {
    var url;
    try {
      url = new URL(value, w.document.baseURI);
    } catch (e) {
      return false;
    }
    var origin = w.location.origin;
    // Session Replay and the survey import run in workers; only a page's own script can make a blob URL.
    // In a sandboxed frame both origins are "null", which w.origin says and w.location.origin does not.
    if (url.protocol === "blob:") return url.origin === w.origin && /^(Shared)?Worker /.test(sink || "");
    // An encoded slash or backslash could climb out of a trusted folder on the server.
    if (/%2f|%5c/i.test(url.pathname)) return false;
    var address = url.origin + url.pathname;
    for (var i = 0; i < trusted.length; i++) {
      var entry = trusted[i].charAt(0) === "/" ? origin + trusted[i] : trusted[i];
      if (address === entry || (/\/$/.test(entry) && address.indexOf(entry) === 0)) return true;
    }
    return false;
  }

  try {
    w.trustedTypes.createPolicy("default", {
      createScriptURL: function (value, type, sink) {
        return isTrustedScriptUrl(value, sink) ? value : null;
      },
      createHTML: function (value, type, sink) {
        // Written in pieces, each piece looks harmless alone.
        if (/^Document write/.test(sink || "")) return null;
        // Text without a tag cannot run anything. React creates script elements from an empty one, spelled
        // here with an escape: the plain closing tag would end this inline script.
        if (value.indexOf("<") === -1 || value === "<script><\/script>") return value;
        try {
          return state.isSafeHtml && state.isSafeHtml(value) ? value : null;
        } catch (e) {
          // Thrown from here, it would reach the code that set the markup, even in report-only mode.
          return null;
        }
      }
    });
  } catch (e) {
    // A page can have one default policy, and creating a second throws. The one already there stays.
  }
}`;

/** The inline script the root layout renders. `<` is escaped so no configured URL can close the tag. */
export const buildCspBootstrapScript = (trustedScripts: string[]): string => {
  const trustedJson = JSON.stringify(trustedScripts).replaceAll("<", String.raw`\u003c`);
  return `(${BOOTSTRAP_SOURCE})(window, ${trustedJson});`;
};
