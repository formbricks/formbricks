import type { NextConfig } from "next";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

// How the SDK Core files mobile shells download are served (spec section 5, ADR 0071). The manifest
// names the current file and must reach apps within a minute of a deploy, so it is cached for 60 s.
// The file itself sits under the 30-day `/js/*` rule: its name carries a content hash, so a new file is a
// new URL.

// next.config.mjs validates the app env when it is imported (see lib/next-config-csp.test.ts).
const REQUIRED_ENV = {
  DATABASE_URL: "postgresql://user:password@localhost:5432/formbricks",
  ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  CUBEJS_API_SECRET: "test-cubejs-secret",
  CUBEJS_API_URL: "http://localhost:4000",
  HUB_API_URL: "http://localhost:8080",
  HUB_API_KEY: "test-hub-key",
  REDIS_URL: "redis://localhost:6379",
};

let nextConfig: NextConfig;

/** Every value the config's rules set for this header on this path, in rule order. */
const headerValues = async (pathname: string, key: string): Promise<string[]> => {
  const rules = (await nextConfig.headers?.()) ?? [];
  return rules.flatMap((rule) => {
    const matches = getPathMatch(rule.source, { strict: true, removeUnnamedParams: true, sensitive: false });
    if (matches(pathname) === false) return [];
    return rule.headers.filter((header) => header.key === key).map((header) => header.value);
  });
};

beforeAll(async () => {
  for (const [name, value] of Object.entries(REQUIRED_ENV)) {
    vi.stubEnv(name, value);
  }
  nextConfig = (await import("../next.config.mjs")).default;
}, 30_000);

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("the SDK Core manifest, /js/sdk/mobile.json", () => {
  test("is JSON, set by one rule only", async () => {
    expect(await headerValues("/js/sdk/mobile.json", "Content-Type")).toEqual([
      "application/json; charset=UTF-8",
    ]);
  });

  test("is cached for 60 s, at the CDN too, never for the 30 days the files get", async () => {
    const cacheControl = await headerValues("/js/sdk/mobile.json", "Cache-Control");

    expect(cacheControl).toHaveLength(1);
    expect(cacheControl[0]).toMatch(/(^|[\s,])max-age=60(,|$)/);
    expect(cacheControl[0]).toMatch(/(^|[\s,])s-maxage=60(,|$)/);
    expect(cacheControl[0]).not.toContain("2592000");
  });
});

describe("the mobile SDK Core file, /js/sdk/mobile-<sha12>.umd.cjs", () => {
  test("keeps the 30-day JavaScript rule, made safe by its content-hash name", async () => {
    expect(await headerValues("/js/sdk/mobile-41646eaefb2c.umd.cjs", "Content-Type")).toEqual([
      "application/javascript; charset=UTF-8",
    ]);
    const cacheControl = await headerValues("/js/sdk/mobile-41646eaefb2c.umd.cjs", "Cache-Control");
    expect(cacheControl).toHaveLength(1);
    expect(cacheControl[0]).toContain("s-maxage=2592000");
  });
});

// The survey runtime imports a survey's date-fns locale with `import()` (ENG-7994). A module script is
// refused unless it is served as JavaScript, and an embed on a customer's page imports it cross-origin,
// which needs the CORS header. The `?v=` token in the URL is what lets it keep the 30-day rule.
describe("the on-demand date-fns locales, /js/date-fns-locales/*", () => {
  test("are JavaScript, open to any origin and cached like the bundle", async () => {
    const pathname = "/js/date-fns-locales/ptBR.js";
    expect(await headerValues(pathname, "Content-Type")).toEqual(["application/javascript; charset=UTF-8"]);
    expect(await headerValues(pathname, "Access-Control-Allow-Origin")).toEqual(["*"]);
    const cacheControl = await headerValues(pathname, "Cache-Control");
    expect(cacheControl).toHaveLength(1);
    expect(cacheControl[0]).toContain("s-maxage=2592000");
  });
});
