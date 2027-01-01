/**
 * Whether two routers are certain to read a request path the same way.
 *
 * The API server's router and the Next.js router each normalise a path before matching it: they
 * decode escapes, resolve dot segments and join slashes at different steps. A path written in an
 * unusual way can then name one route to one router and another route to the other, or reach a
 * handler here that Next.js would answer 404 for. Such a path is never routed here. It goes to
 * Next.js as it arrived, so the answer is the one a single-process container gives.
 *
 * A canonical path starts with `/`, has no empty, `.` or `..` segment, no backslash, no `#` and no
 * control character, and escapes only what must be escaped: an escape of a letter, a digit, `-`, `.`, `_`
 * or `~` (which reads the same unescaped), of `/` or `\`, of a control character, or one that is not
 * valid UTF-8, makes it not canonical. Escaped spaces and other reserved or non-ASCII characters,
 * as file names have them, are canonical.
 */
const UNRESERVED_OR_SEPARATOR = /[A-Za-z0-9\-._~/\\]/;
const ESCAPE = /%([0-9a-fA-F]{2})?/g;

const isCanonicalEscape = (hex: string | undefined): boolean => {
  if (hex === undefined) return false;
  const code = Number.parseInt(hex, 16);
  if (code < 0x20 || code === 0x7f) return false;
  return !UNRESERVED_OR_SEPARATOR.test(String.fromCodePoint(code));
};

const hasControlCharacter = (path: string): boolean => {
  for (let index = 0; index < path.length; index++) {
    const code = path.codePointAt(index) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

export const isCanonicalPath = (path: string): boolean => {
  if (!path.startsWith("/") || path.includes("\\") || path.includes("#") || hasControlCharacter(path)) {
    return false;
  }
  const segments = path.split("/").slice(1);
  // The last segment may be empty: a trailing slash, which has its own rule.
  if (segments.slice(0, -1).includes("") || segments.some((segment) => segment === "." || segment === "..")) {
    return false;
  }
  for (const match of path.matchAll(ESCAPE)) {
    if (!isCanonicalEscape(match[1])) return false;
  }
  try {
    decodeURIComponent(path);
  } catch {
    return false;
  }
  return true;
};
