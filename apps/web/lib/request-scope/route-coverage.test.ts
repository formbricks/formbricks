import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";

/** Wrappers that open the request scope around the handler they return. */
const WRAPPED =
  /^(withRequestScope|withV1ApiWrapper|withV3ApiWrapper|createContinueKeyRoute)[(<]|^withAuthRequestBodyLimit\(withRequestScope\(/;

/** The same wrappers, passed to another wrapper as an argument on a line of its own. */
const WRAPPED_ARGUMENT = /^\s+(withRequestScope|withV1ApiWrapper|withV3ApiWrapper)[(<]/m;

/** The v2 routes open the scope inside their handler, through `authenticatedApiClient` or `apiWrapper`. */
const OPENS_INSIDE = /\b(authenticatedApiClient|apiWrapper)\(/;

/** Routes that read nothing from the request scope, each with the reason. */
const EXEMPT = new Map([
  // Navigation for pages: stays in Next.js and reads the request through it.
  ["app/(redirects)/environments/[environmentId]/[...path]/route.ts", "page redirect"],
  ["app/(redirects)/environments/[environmentId]/route.ts", "page redirect"],
  ["app/(redirects)/legacy-organization-settings/[workspaceId]/[[...path]]/route.ts", "page redirect"],
  ["app/(redirects)/marketing-links/[[...path]]/route.ts", "page redirect"],
  ["app/(redirects)/organizations/[organizationId]/route.ts", "page redirect"],
  // Take no request.
  ["app/health/route.ts", "takes no request"],
  ["app/health/ready/route.ts", "takes no request"],
  ["modules/api/v2/health/route.ts", "takes no request"],
  // Stays in Next.js: it renders an image with next/og (ADR 0131).
  ["app/api/v1/client/og/route.tsx", "stays in Next.js"],
  // Handlers that app/api/auth/saml/* exports inside the scope.
  ["modules/ee/auth/saml/api/authorize/route.ts", "wrapped where it is exported"],
  ["modules/ee/auth/saml/api/callback/route.ts", "wrapped where it is exported"],
  ["modules/ee/auth/saml/api/token/route.ts", "wrapped where it is exported"],
  ["modules/ee/auth/saml/api/userinfo/route.ts", "wrapped where it is exported"],
]);

const routeFiles = ["app", "modules"].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /(^|\/)route\.tsx?$/.test(path))
    .map((path) => join(root, path))
);

const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** The value a `const name = …` in this file starts with, for `export const GET = handler;`. */
const initializerOf = (source: string, name: string): string =>
  new RegExp(`^const ${name} = (.*)$`, "m").exec(source)?.[1] ?? "";

/**
 * The handlers a route file defines itself that run outside a request scope. A handler another module
 * defines (`export { GET } from …`, `export { POST }`) is judged in the file that defines it.
 */
export const findBareHandlers = (rawSource: string): string[] => {
  const source = withoutComments(rawSource);
  const bare: string[] = [];

  for (const match of source.matchAll(new RegExp(`^export (?:async )?function (${METHODS})\\b`, "gm"))) {
    const body = source.slice(match.index).split(/^export /m)[1] ?? "";
    if (!OPENS_INSIDE.test(body)) bare.push(match[1]);
  }

  for (const match of source.matchAll(new RegExp(`^export const (${METHODS}) = (.*)$`, "gm"))) {
    const [, method, start] = match;
    const body = source.slice(match.index).split(/^export /m)[1] ?? "";
    const alias = /^(\w+);$/.exec(start)?.[1];
    // `export const GET = withMetrics("count", withV3ApiWrapper({…}))`: the wrapper is an argument.
    const expression = source.slice(match.index).split(/^\);$/m)[0];
    const opensScope =
      WRAPPED.test(alias ? initializerOf(source, alias) : start) ||
      (/^\w+\($/.test(start) && WRAPPED_ARGUMENT.test(expression)) ||
      OPENS_INSIDE.test(body) ||
      // A fixed answer to a CORS preflight reads nothing.
      (method === "OPTIONS" && /^(async )?\(\)/.test(start));
    if (!opensScope) bare.push(method);
  }

  return bare;
};

describe("findBareHandlers", () => {
  test.each([
    ["export const GET = withRequestScope(handleGet);", []],
    ["export const POST = withV3ApiWrapper<undefined, TProps>({", []],
    ["export const GET = withAuthRequestBodyLimit(withRequestScope(handler));", []],
    ["const handler = withRequestScope(async (request: Request) => {\n});\nexport const GET = handler;", []],
    ["export const GET = async (request: Request) =>\n  authenticatedApiClient({ request });", []],
    ["export const OPTIONS = (): Response => new Response(null);", []],
    ["export const GET = async (request: Request) => new Response(request.url);", ["GET"]],
    ["export async function POST(request: Request) {\n  return new Response();\n}", ["POST"]],
    ["const handler = async (request: Request) => new Response();\nexport const GET = handler;", ["GET"]],
    ["export const GET = withAuthRequestBodyLimit(handler);", ["GET"]],
    ['export const GET = withMetrics(\n  "count",\n  withV3ApiWrapper({\n    auth: "both",\n  })\n);', []],
    ['export const GET = withMetrics(\n  "count",\n  async (r: Request) => b(r)\n);', ["GET"]],
    // One wrapped handler does not cover its neighbour, and a comment covers nothing.
    [
      "export const GET = withRequestScope(a);\n// withRequestScope(\nexport const DELETE = async (r: Request) => b(r);",
      ["DELETE"],
    ],
    ["export { OPTIONS } from './x';\nexport const POST = async (r: Request) => b(r);", ["POST"]],
  ])("%s", (source, expected) => {
    expect(findBareHandlers(source)).toEqual(expected);
  });
});

describe("request scope coverage", () => {
  test("every handler a route file defines opens the request scope, or its route is exempt", () => {
    const bare = routeFiles
      .filter((path) => !EXEMPT.has(path))
      .flatMap((path) => findBareHandlers(readFileSync(path, "utf8")).map((method) => `${method} ${path}`));

    expect(routeFiles.length).toBeGreaterThan(300);
    expect(bare).toEqual([]);
  });

  test("no exemption outlives its route", () => {
    expect([...EXEMPT.keys()].filter((path) => !routeFiles.includes(path))).toEqual([]);
  });
});
