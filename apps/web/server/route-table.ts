import type { TRouteGroup } from "./config";

export const HTTP_METHODS = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "DELETE", "PATCH"] as const;
export type THttpMethod = (typeof HTTP_METHODS)[number];

export type TRouteParams = Record<string, string | string[]>;

/** A Next.js route handler: the request, then the route's parameters as a promise. */
export type TRouteHandler = (
  request: Request,
  context: { params: Promise<TRouteParams> }
) => Response | Promise<Response>;

export type TRouteModule = Partial<Record<THttpMethod, TRouteHandler>>;

export type TRouteDefinition = {
  /** The URL path with `:name` for a dynamic segment and a trailing `*` for a catch-all. */
  patterns: string[];
  group: TRouteGroup;
  /** The name of the catch-all parameter, when the route has one. */
  catchAll: string | null;
};

/** Routes that stay in Next.js whatever the groups say. */
const NEXT_ONLY_ROUTES: ReadonlySet<string> = new Set([
  // Renders an image with the framework's image renderer (ADR 0132).
  "/api/v1/client/og",
]);

const GROUP_PREFIXES: readonly (readonly [prefix: string, group: TRouteGroup])[] = [
  ["/api/internal", "internal"],
  ["/api/v3", "v3"],
  ["/api/v1/management", "management"],
  ["/api/v2/management", "management"],
  ["/api/v2/organizations", "management"],
  ["/api/v2/roles", "management"],
  ["/api/v2/me", "management"],
  ["/api/v2/health", "management"],
  ["/api/v1/webhooks", "management"],
  ["/storage", "storage"],
  ["/api/v1/client", "client"],
  ["/api/v2/client", "client"],
];

const hasPathPrefix = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}/`);

/**
 * The group a path belongs to. Everything not named above (sign-in, OAuth, MCP, the gateway hooks,
 * integrations and their callbacks) is the last group to move.
 */
export const getRouteGroup = (path: string): TRouteGroup =>
  GROUP_PREFIXES.find(([prefix]) => hasPathPrefix(path, prefix))?.[1] ?? "auth";

const CATCH_ALL = /^\[\.\.\.([^\]]+)\]$/;
const OPTIONAL_CATCH_ALL = /^\[\[\.\.\.([^\]]+)\]\]$/;
const DYNAMIC = /^\[([^\].]+)\]$/;
const ROUTE_GROUP_FOLDER = /^\([^)]+\)$/;
// The router reads these characters in a path as its own syntax.
const ROUTER_SYNTAX = /[:*()]/;

type TSegment =
  | { kind: "skip" }
  | { kind: "static" | "dynamic"; part: string }
  | { kind: "catch-all"; name: string; optional: boolean };

const readSegment = (file: string, segment: string): TSegment => {
  if (ROUTE_GROUP_FOLDER.test(segment)) return { kind: "skip" };

  const optional = OPTIONAL_CATCH_ALL.exec(segment);
  const catchAll = optional ?? CATCH_ALL.exec(segment);
  if (catchAll) return { kind: "catch-all", name: catchAll[1], optional: optional !== null };

  const dynamic = DYNAMIC.exec(segment);
  if (dynamic) return { kind: "dynamic", part: `:${dynamic[1]}` };

  if (ROUTER_SYNTAX.test(segment) || segment.startsWith("[")) {
    throw new Error(`${file}: segment "${segment}" is not a route segment the API server understands`);
  }
  return { kind: "static", part: segment };
};

/**
 * Turn a route file's path below `app/` (for example `api/v3/surveys/[surveyId]/route.ts`) into the
 * URL patterns it serves, following the Next.js folder conventions: `(name)` folders are not part of
 * the URL, `[name]` is one segment, `[...name]` is one or more and `[[...name]]` is zero or more.
 * Returns null for a file that is not a route the API server may serve.
 */
export const toRouteDefinition = (file: string): TRouteDefinition | null => {
  const segments = file.split("/");
  if (!/^route\.tsx?$/.test(segments.pop() ?? "")) return null;

  const parts: string[] = [];
  let catchAll: { name: string; optional: boolean } | null = null;
  for (const segment of segments) {
    const read = readSegment(file, segment);
    if (read.kind === "skip") continue;
    if (catchAll !== null) throw new Error(`${file}: a catch-all segment must be the last one`);
    if (read.kind === "catch-all") catchAll = read;
    else parts.push(read.part);
  }

  const base = `/${parts.join("/")}`;
  if (NEXT_ONLY_ROUTES.has(base)) return null;

  const patterns: string[] = [];
  if (catchAll === null || catchAll.optional) patterns.push(base);
  if (catchAll !== null) patterns.push(`${base === "/" ? "" : base}/*`);
  return { patterns, group: getRouteGroup(base), catchAll: catchAll?.name ?? null };
};

/**
 * The parameters a handler receives for a matched route. A catch-all is the list of its segments, as
 * in Next.js; without any segment an optional catch-all is left out.
 */
export const toRouteParams = (
  matched: Record<string, string | undefined>,
  catchAll: string | null
): TRouteParams => {
  const params: TRouteParams = {};
  for (const [name, value] of Object.entries(matched)) {
    if (value === undefined) continue;
    if (name !== "*") {
      params[name] = value;
      continue;
    }
    if (catchAll !== null && value !== "") params[catchAll] = value.split("/");
  }
  return params;
};

type TResolvedMethod =
  | { kind: "handler"; handler: TRouteHandler; headOnly: boolean }
  | { kind: "response"; response: Response };

/**
 * The handler for a method, with the methods Next.js fills in for a route file: `HEAD` runs `GET`,
 * `OPTIONS` answers 204 with the allowed methods, and a method the file does not export answers 405.
 */
export const resolveMethod = (module: TRouteModule, method: string): TResolvedMethod => {
  const implemented = new Set<string>(HTTP_METHODS.filter((name) => typeof module[name] === "function"));
  const own = implemented.has(method) ? module[method as THttpMethod] : undefined;
  if (own) return { kind: "handler", handler: own, headOnly: false };

  if (method === "HEAD" && module.GET) return { kind: "handler", handler: module.GET, headOnly: true };
  if (method === "OPTIONS") {
    const allow = new Set(["OPTIONS", ...implemented]);
    if (implemented.has("GET")) allow.add("HEAD");
    return {
      kind: "response",
      response: new Response(null, {
        status: 204,
        headers: { Allow: [...allow].sort((a, b) => a.localeCompare(b, "en")).join(", ") },
      }),
    };
  }
  return { kind: "response", response: new Response(null, { status: 405 }) };
};
