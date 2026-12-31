// @vitest-environment node
import { describe, expect, test } from "vitest";
import { parseRouteGroups, parseServerMode } from "./config";
import { createCookieJar, parseCookieHeader, serializeSetCookie } from "./cookie-jar";
import { applyApiRewrites, findApiRedirect, getConfiguredResponseHeaders } from "./response-rules";
import { getRouteGroup, toRouteDefinition } from "./route-table";

describe("server settings", () => {
  test("single is the mode when nothing is set", () => {
    expect([parseServerMode(undefined), parseServerMode(" "), parseServerMode("split")]).toEqual([
      "single",
      "single",
      "split",
    ]);
    expect(() => parseServerMode("both")).toThrow(/FORMBRICKS_SERVER_MODE/);
  });

  test("groups default to none, and a name that is not a group stops the start", () => {
    expect([...parseRouteGroups(undefined)]).toEqual([]);
    expect([...parseRouteGroups(" internal, v3 ,")]).toEqual(["internal", "v3"]);
    expect(parseRouteGroups("all").size).toBe(6);
    expect(() => parseRouteGroups("internal,v4")).toThrow(/unknown group "v4"/);
    expect(() => parseRouteGroups("all,v3")).toThrow(/cannot be combined/);
  });
});

describe("the route table", () => {
  test.each([
    ["api/v3/surveys/route.ts", ["/api/v3/surveys"], "v3", null],
    [
      "api/(internal)/unify-feedback/sources/[id]/route.ts",
      ["/api/unify-feedback/sources/:id"],
      "auth",
      null,
    ],
    ["api/auth/[...all]/route.ts", ["/api/auth/*"], "auth", "all"],
    [
      "storage/[workspaceId]/[[...path]]/route.ts",
      ["/storage/:workspaceId", "/storage/:workspaceId/*"],
      "storage",
      "path",
    ],
    [
      ".well-known/oauth-authorization-server/route.ts",
      ["/.well-known/oauth-authorization-server"],
      "auth",
      null,
    ],
    [
      "api/v2/client/[workspaceId]/responses/route.ts",
      ["/api/v2/client/:workspaceId/responses"],
      "client",
      null,
    ],
    ["api/v2/roles/route.ts", ["/api/v2/roles"], "management", null],
  ])("%s", (file, patterns, group, catchAll) => {
    expect(toRouteDefinition(file)).toEqual({ patterns, group, catchAll });
  });

  test("leaves the social-preview image route and non-route files to Next.js", () => {
    expect(toRouteDefinition("api/v1/client/og/route.tsx")).toBeNull();
    expect(toRouteDefinition("api/v3/surveys/lib/operations.ts")).toBeNull();
  });

  test("refuses a folder name the router would read as its own syntax", () => {
    expect(() => toRouteDefinition("api/v3/a:b/route.ts")).toThrow(/not a route segment/);
    expect(() => toRouteDefinition("api/[...all]/more/route.ts")).toThrow(/must be the last/);
  });

  test("matches a group on whole segments", () => {
    expect([getRouteGroup("/api/v3"), getRouteGroup("/api/v3x/a"), getRouteGroup("/api/internal/a")]).toEqual(
      ["v3", "auth", "internal"]
    );
  });
});

describe("cookies", () => {
  test("parses a Cookie header as Next.js does: decoded, the last duplicate counting", () => {
    expect([...parseCookieHeader("a=1; b=x%20y; a=2; flag; c=%E0%A4%A")]).toEqual([
      ["a", "2"],
      ["b", "x y"],
      ["flag", "true"],
      ["c", "%E0%A4%A"],
    ]);
    expect(parseCookieHeader(null).size).toBe(0);
  });

  test("serializes a cookie in the order and form Next.js uses", () => {
    expect(
      serializeSetCookie({
        name: "s",
        value: "a b",
        domain: "example.com",
        expires: new Date("2030-01-01T00:00:00Z"),
        secure: true,
        httpOnly: true,
        sameSite: "none",
        partitioned: true,
        priority: "high",
        path: "/app",
      })
    ).toBe(
      "s=a%20b; Path=/app; Expires=Tue, 01 Jan 2030 00:00:00 GMT; Domain=example.com; Secure; HttpOnly; SameSite=none; Partitioned; Priority=high"
    );
  });

  test("a cookie set twice is written once, with the last value", () => {
    const jar = createCookieJar("a=1");
    jar.set("b", "1");
    jar.set("b", "2");
    expect([jar.has("b"), jar.get("b"), jar.getAll().length]).toEqual([true, { name: "b", value: "2" }, 2]);
    expect(jar.getSetCookieHeaders()).toEqual(["b=2; Path=/"]);
  });
});

describe("the rules shared with next.config.mjs", () => {
  test("redirects the old v1 paths permanently and nothing else", () => {
    expect(findApiRedirect("/api/v1/surveys")).toEqual({
      location: "/api/v1/management/surveys",
      status: 308,
    });
    expect(findApiRedirect("/API/V1/ME")).toEqual({ location: "/api/v1/management/me", status: 308 });
    expect(findApiRedirect("/api/v1/surveys/abc")).toBeNull();
  });

  test("rewrites project-teams to workspace-teams", () => {
    expect(applyApiRewrites("/api/v2/organizations/o%201/project-teams")).toBe(
      "/api/v2/organizations/o%201/workspace-teams"
    );
    expect(applyApiRewrites("/api/v2/organizations/o1/teams")).toBe("/api/v2/organizations/o1/teams");
  });

  test("gives an API path the headers the config gives it", async () => {
    const management = await getConfiguredResponseHeaders("/api/v1/management/me");
    expect(Object.fromEntries(management)).toEqual({
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
      "referrer-policy": "strict-origin-when-cross-origin",
      "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
      "x-content-type-options": "nosniff",
      "x-frame-options": "SAMEORIGIN",
    });

    expect(
      (await getConfiguredResponseHeaders("/api/v2/client/w/responses")).get("access-control-max-age")
    ).toBe("7200");
    expect(
      (await getConfiguredResponseHeaders("/storage/w/public/a.PDF")).get("content-security-policy")
    ).toBe("default-src 'none'; object-src 'self'; frame-ancestors 'self'");
    expect(
      (await getConfiguredResponseHeaders("/storage/w/public/a.html")).get("content-security-policy")
    ).toBe("default-src 'none'; frame-ancestors 'self'; sandbox");
  });
});
