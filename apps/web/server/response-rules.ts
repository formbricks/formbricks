import { compile, match, pathToRegexp } from "path-to-regexp";
import { API_REDIRECTS, API_REWRITES } from "../next-config/api-routes.mjs";
import { getHeaders } from "../next-config/headers.mjs";

/**
 * The `headers`, `redirects` and `rewrites` rules of next.config.mjs, applied by the API server to the
 * requests it answers itself. The rules are imported, not copied, and matched with the path matcher
 * Next.js uses (path-to-regexp 6, case-insensitive), so a path gets the same headers from either server.
 */

// Next.js compiles a rule's `source` with these options (shared/lib/router/utils/path-match).
const MATCH_OPTIONS = { delimiter: "/", sensitive: false, strict: true } as const;

type THeaderRule = { matches: (path: string) => boolean; headers: { key: string; value: string }[] };

let headerRules: Promise<THeaderRule[]> | undefined;
const loadHeaderRules = (): Promise<THeaderRule[]> =>
  (headerRules ??= getHeaders().then((rules) =>
    rules.map((rule) => {
      const pattern = pathToRegexp(rule.source, [], MATCH_OPTIONS);
      return { matches: (path: string) => pattern.test(path), headers: rule.headers };
    })
  ));

/**
 * The configured response headers for a path, later rules replacing earlier ones. They replace a
 * header of the same name set by a handler, as they do in Next.js.
 */
export const getConfiguredResponseHeaders = async (path: string): Promise<Headers> => {
  const headers = new Headers();
  for (const rule of await loadHeaderRules()) {
    if (!rule.matches(path)) continue;
    for (const { key, value } of rule.headers) headers.set(key, value);
  }
  return headers;
};

const toRewriter = (rule: { source: string; destination: string }) => {
  const read = match<Record<string, string>>(rule.source, { ...MATCH_OPTIONS, decode: decodeURIComponent });
  const write = compile<Record<string, string>>(rule.destination, { encode: encodeURIComponent });
  return (path: string): string | null => {
    const matched = read(path);
    return matched ? write(matched.params) : null;
  };
};

const redirects = API_REDIRECTS.map((rule) => ({ rewrite: toRewriter(rule), permanent: rule.permanent }));
const rewrites = API_REWRITES.map(toRewriter);

/** Where a path is redirected to, with the status Next.js uses: 308 for a permanent one, 307 otherwise. */
export const findApiRedirect = (path: string): { location: string; status: 307 | 308 } | null => {
  for (const { rewrite, permanent } of redirects) {
    const location = rewrite(path);
    if (location !== null) return { location, status: permanent ? 308 : 307 };
  }
  return null;
};

/** The path a request is served from when a rewrite matches it; the path itself otherwise. */
export const applyApiRewrites = (path: string): string => {
  for (const rewrite of rewrites) {
    const rewritten = rewrite(path);
    if (rewritten !== null) return rewritten;
  }
  return path;
};
