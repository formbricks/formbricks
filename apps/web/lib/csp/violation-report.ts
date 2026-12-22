import { getCspRoute } from "./content-security-policy";

/** What is sent about a violation. It never holds a page's URL or content, nor a URL's query. */
export interface TCspViolationReport {
  directive: string;
  disposition: "enforce" | "report";
  /** The blocked URL's origin, or the browser's keyword for what it blocked (`inline`, `eval`). */
  blocked: string;
  /** The DOM sink of a Trusted Types violation, such as `Element innerHTML`. */
  sink?: string;
  /** The script that caused it: a bundle with its position, `document`, or another origin. */
  source: string;
  /** The page, with every part that can identify a record or carry a token replaced by `*`. */
  route: string;
}

const EXTENSION_SCHEME =
  /^(?:chrome|moz|safari-web|safari|ms-browser|webkit-masked-url)(?:-extension)?(?::|$)/;
const BUNDLE_PATH = /\/(?:_next\/static|js)\/[\w./~-]+$/;
// A sample is the sink, `|`, then the start of the value, which is page content.
const SINK = /^([A-Za-z]+ [A-Za-z]+)\|/;
const KEYWORD = /^[a-z][a-z-]*$/;
// Words of our own routes. Ids, tokens and slugs carry digits or capitals, or sit under OPAQUE_ROUTES.
const ROUTE_WORD = /^\(?[a-z]+(?:-[a-z]+)*\)?$/;
const MAX_ROUTE_WORD_LENGTH = 20;
// Everything after these is an id, a token or a slug its author chose.
const OPAQUE_ROUTES = new Set(["s", "c", "i", "p"]);

const parseUrl = (value: string): URL | undefined => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

const stripBasePath = (pathname: string, basePath: string): string =>
  basePath && pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : pathname;

export const redactRoute = (pathname: string, basePath = ""): string => {
  const segments = stripBasePath(pathname, basePath).split("/").filter(Boolean);
  const isOpaque = OPAQUE_ROUTES.has(segments[0]?.toLowerCase());
  const redacted = segments.map((segment, index) => {
    if (index === 0 && isOpaque) return segment;
    const isWord = ROUTE_WORD.test(segment) && segment.length <= MAX_ROUTE_WORD_LENGTH;
    return isWord && !isOpaque ? segment : "*";
  });
  return `/${redacted.join("/")}`;
};

/** Whether the page is a public survey page, whose traffic is not ours to bound. */
export const isPublicSurveyPage = (pathname: string, basePath = ""): boolean =>
  getCspRoute(stripBasePath(pathname, basePath)).profile === "survey";

/** Extensions run in the page and break its policy on their own; nothing here can fix those. */
export const isExtensionViolation = (
  event: Pick<SecurityPolicyViolationEvent, "blockedURI" | "sourceFile">
): boolean => EXTENSION_SCHEME.test(event.blockedURI) || EXTENSION_SCHEME.test(event.sourceFile);

const describeBlocked = (blockedUri: string): string => {
  if (KEYWORD.test(blockedUri)) return blockedUri;
  const url = parseUrl(blockedUri);
  if (!url) return "unknown";
  return url.origin === "null" ? url.protocol : url.origin;
};

const describeSource = (
  { sourceFile, lineNumber, columnNumber }: SecurityPolicyViolationEvent,
  pageOrigin: string
): string => {
  const url = parseUrl(sourceFile);
  if (!url) return "unknown";
  if (BUNDLE_PATH.test(url.pathname)) {
    // The origin stays on a script from elsewhere: the asset CDN, or a site we did not expect.
    const origin = url.origin === pageOrigin ? "" : url.origin;
    return `${origin}${url.pathname}:${lineNumber}:${columnNumber}`;
  }
  // An inline script's source is the page's own URL, which can carry a token.
  if (url.origin === pageOrigin) return "document";
  return url.origin === "null" ? url.protocol : url.origin;
};

export const toCspViolationReport = (
  event: SecurityPolicyViolationEvent,
  page: Pick<Location, "origin" | "pathname">,
  basePath = ""
): TCspViolationReport => ({
  directive: event.effectiveDirective,
  disposition: event.disposition,
  blocked: describeBlocked(event.blockedURI),
  sink: SINK.exec(event.sample)?.[1],
  source: describeSource(event, page.origin),
  route: redactRoute(page.pathname, basePath),
});
