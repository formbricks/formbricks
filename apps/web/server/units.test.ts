// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { isCanonicalPath } from "./canonical-path";
import { parseRouteGroups } from "./config";
import { createCookieJar } from "./cookie-jar";
import { applyApiRewrites, findApiRedirect, getConfiguredResponseHeaders } from "./response-rules";
import { getRouteGroup, toRouteDefinition } from "./route-table";

describe("server settings", () => {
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

describe("paths the two routers could read differently", () => {
  test.each([
    "/api/v3/surveys",
    "/api/v3/surveys/",
    "/storage/cm0000/public/my%20file%20(1).png",
    "/storage/cm0000/public/%C3%BCbersicht.pdf",
    "/api/v1/management/responses/abc%3Fdef",
    "/",
  ])("%s is canonical", (path) => {
    expect(isCanonicalPath(path)).toBe(true);
  });

  test.each([
    ["an escaped letter", "/api/v3/%73urveys"],
    ["an escaped dot segment", "/storage/%2e%2e/api/v3/surveys"],
    ["an escaped slash", "/storage/..%2Fapi/v3/surveys"],
    ["an escaped backslash", "/storage/a%5Cb"],
    ["a dot segment", "/storage/../api/v3/surveys"],
    ["a single-dot segment", "/api/v3/./surveys"],
    ["a trailing dot segment", "/api/v3/surveys/.."],
    ["an empty segment", "/api//v3/surveys"],
    ["a leading empty segment", "//api/v3/surveys"],
    ["a fragment", "/api/v3/workflows/w1/webhook/regenerate#x"],
    ["a backslash", "/api\\v3/surveys"],
    ["an escaped NUL", "/api/v3/surveys%00"],
    ["a control character", "/api/v3/sur\tveys"],
    ["a stray percent sign", "/api/v3/100%"],
    ["an escape that is not UTF-8", "/storage/a/public/%ff.png"],
    ["an absolute-form target", "http://attacker.example/api/v3/surveys"],
    ["the asterisk form", "*"],
  ])("%s is not: %s", (_reason, path) => {
    expect(isCanonicalPath(path)).toBe(false);
  });
});

describe("cookies", () => {
  test("a full Cookie header costs one pass, not one per cookie", () => {
    // 16 KB is the most Node accepts in headers. Seeding the response store with the request's cookies
    // rewrote every `Set-Cookie` on each insert: millions of header writes, ~700 ms of blocked loop.
    const header = Array.from({ length: 3000 }, (_, index) => `c${index}=v`).join("; ");
    const appends = vi.spyOn(Headers.prototype, "append");

    const cookies = createCookieJar(header);
    cookies.set("written", "1");
    const responseHeaders = new Headers();
    cookies.applyTo(responseHeaders);
    const headerWrites = appends.mock.calls.length;
    appends.mockRestore();

    expect(headerWrites).toBeLessThan(10);
    expect(cookies.getAll()).toHaveLength(3001);
    expect(responseHeaders.getSetCookie()).toEqual(["written=1; Path=/"]);
  });

  test("reads the request's cookies decoded, the last of a repeated name counting", () => {
    const jar = createCookieJar("a=1; b=x%20y; a=2");
    expect(jar.getAll()).toEqual([
      expect.objectContaining({ name: "a", value: "2" }),
      expect.objectContaining({ name: "b", value: "x y" }),
    ]);
    expect(createCookieJar(null).getAll()).toEqual([]);
  });

  test("a write is readable at once and a delete leaves an expired, empty cookie", () => {
    const jar = createCookieJar("a=1");
    jar.set("b", "1");
    jar.set("b", "2");
    jar.delete("a");

    expect(jar.get("b")).toMatchObject({ name: "b", value: "2" });
    expect(jar.get("a")).toMatchObject({ name: "a", value: "" });

    const headers = new Headers();
    jar.applyTo(headers);
    expect(headers.getSetCookie()).toEqual([
      "a=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "b=2; Path=/",
    ]);
  });

  test("leaves a response alone when the handler wrote nothing", () => {
    const headers = new Headers([["set-cookie", "own=1; Max-Age=0"]]);
    createCookieJar("a=1").applyTo(headers);
    expect(headers.getSetCookie()).toEqual(["own=1; Max-Age=0"]);
  });

  test("the response's own cookie wins over a write of the same name, as Next.js merges them", () => {
    const jar = createCookieJar(null);
    jar.set("session", "from-store", { httpOnly: true });
    jar.set("other", "1", { secure: true, sameSite: "lax", maxAge: 60 });
    const headers = new Headers([["set-cookie", "session=from-response; Path=/; HttpOnly"]]);

    jar.applyTo(headers);

    const [session, other] = headers.getSetCookie();
    expect(session).toBe("session=from-response; Path=/; HttpOnly");
    expect(other).toMatch(/^other=1; Path=\/; Expires=[^;]+; Max-Age=60; Secure; SameSite=lax$/);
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
