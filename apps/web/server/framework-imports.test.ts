import { describe, expect, test } from "vitest";
import { checkFrameworkImports, checkFrontendModules, isFrontendModule } from "./framework-imports";

const allowlist = { "next/server": ["lib/host.ts"], "next/cache": ["lib/a.ts"] };

describe("checkFrameworkImports", () => {
  test("agrees when the bundle imports exactly what the allowlist names", () => {
    const externals = new Map([
      ["next/server.js", ["lib/host.ts"]],
      ["next/cache", ["lib/a.ts"]],
      ["zod", ["lib/anything.ts"]],
    ]);

    expect(checkFrameworkImports(externals, allowlist)).toEqual([]);
  });

  test("reports a module that starts importing a framework package", () => {
    const externals = new Map([
      ["next/server.js", ["lib/host.ts", "modules/new.ts"]],
      ["next/cache", ["lib/a.ts"]],
      ["next/headers", ["modules/other.ts"]],
      ["@sentry/nextjs", ["modules/errors.ts"]],
      ["better-auth/next-js", ["modules/auth.ts"]],
    ]);

    expect(checkFrameworkImports(externals, allowlist)).toEqual([
      "modules/auth.ts imports better-auth/next-js: API code must not depend on it",
      "modules/errors.ts imports @sentry/nextjs: API code must not depend on it",
      "modules/new.ts imports next/server: API code must not depend on it",
      "modules/other.ts imports next/headers: API code must not depend on it",
    ]);
  });

  test("reports an allowlist entry whose import is gone, so the list can only shrink", () => {
    const externals = new Map([["next/server", ["lib/host.ts"]]]);

    expect(checkFrameworkImports(externals, allowlist)).toEqual([
      "lib/a.ts no longer imports next/cache: remove it from the allowlist",
    ]);
  });

  test("reports a subpath of a framework package", () => {
    expect(checkFrameworkImports(new Map([["@sentry/nextjs/server", ["lib/x.ts"]]]), {})).toEqual([
      "lib/x.ts imports @sentry/nextjs/server: API code must not depend on it",
    ]);
  });

  test("does not take a package that only starts with the same letters for the framework", () => {
    expect(checkFrameworkImports(new Map([["next-auth", ["lib/x.ts"]]]), {})).toEqual([]);
  });
});

describe("isFrontendModule", () => {
  test.each([
    ["app/(app)/workspaces/[workspaceId]/page.tsx", null, true],
    ["app/(app)/workspaces/[workspaceId]/lib/workspace.ts", null, true],
    ["modules/ui/components/button/index.tsx", null, true],
    ["modules/survey/hooks/use-thing.ts", '"use client";\nexport const x = 1;', true],
    ["app/api/v3/surveys/route.ts", null, false],
    ["app/lib/api/response.ts", null, false],
    ["app/storage/[workspaceId]/route.ts", null, false],
    ["modules/survey/lib/survey.ts", "export const useClient = 'use client';", false],
  ])("%s -> %s", (path, code, expected) => {
    expect(isFrontendModule(path, code)).toBe(expected);
  });
});

describe("checkFrontendModules", () => {
  test("reports a new frontend module and an allowlisted one that is gone", () => {
    expect(
      checkFrontendModules(["modules/a.tsx", "modules/new.tsx"], ["modules/a.tsx", "modules/b.tsx"])
    ).toEqual([
      "modules/b.tsx is no longer in the bundle: remove it from the allowlist",
      "modules/new.tsx is frontend code: API code must not import it",
    ]);
  });
});
