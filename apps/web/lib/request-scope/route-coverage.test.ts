import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/** What a route handler runs through so that its request scope is open. */
const OPENS_THE_SCOPE =
  /\b(withRequestScope|withV1ApiWrapper|withV3ApiWrapper|authenticatedApiClient|apiWrapper)[(<]/;

/** A file that only passes on handlers another route file defines. */
const ONLY_RE_EXPORTS = /^export (\{[^}]*\}|\*)( from "[^"]+")?;$/m;

/** Routes that read nothing from the request scope, each with the reason. */
const EXEMPT = new Map([
  // Navigation for pages: stays in Next.js and reads the request through it.
  ["app/(redirects)/environments/[environmentId]/[...path]/route.ts", "page redirect"],
  ["app/(redirects)/environments/[environmentId]/route.ts", "page redirect"],
  ["app/(redirects)/legacy-organization-settings/[workspaceId]/[[...path]]/route.ts", "page redirect"],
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

describe("request scope coverage", () => {
  test("every route handler opens the request scope, or is exempt for a stated reason", () => {
    const bare = routeFiles.filter((path) => {
      if (EXEMPT.has(path)) return false;
      const source = readFileSync(path, "utf8");
      return !OPENS_THE_SCOPE.test(source) && !ONLY_RE_EXPORTS.test(source);
    });

    expect(routeFiles.length).toBeGreaterThan(300);
    expect(bare).toEqual([]);
  });

  test("no exemption outlives its route", () => {
    expect([...EXEMPT.keys()].filter((path) => !routeFiles.includes(path))).toEqual([]);
  });
});
