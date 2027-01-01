import { NextRequest } from "next/server";
import { describe, expect, test, vi } from "vitest";
import { getRequestPathname, getRequestSearchParams, stripBasePath } from "./path";

describe("getRequestPathname", () => {
  // A route handler gets a NextRequest built without a base path: Next.js has already removed it.
  test.each(["/api/v1/management/me", "/api/v1/client/workspace-1/responses/", "/s/survey%20id", "/"])(
    "gives what nextUrl.pathname gives a route handler for %s",
    (path) => {
      const url = `https://app.example.com${path}?limit=5`;

      expect(getRequestPathname(new Request(url))).toBe(new NextRequest(url).nextUrl.pathname);
    }
  );

  test("does not remove the base path a second time when it is also the start of a route", async () => {
    // BASE_PATH=/api: the client asked for /api/api/v1/management/me and the handler gets this.
    vi.resetModules();
    vi.doMock("@/lib/env-client", () => ({ NEXT_BASE_PATH: "/api" }));
    const { getRequestPathname: getPathnameUnderApi } = await import("./path");
    const request = new Request("https://app.example.com/api/v1/management/me");

    expect(getPathnameUnderApi(request)).toBe("/api/v1/management/me");
    vi.doUnmock("@/lib/env-client");
  });
});

describe("getRequestSearchParams", () => {
  test("gives the query parameters nextUrl.searchParams gives", () => {
    const url = "https://app.example.com/api/v1/webhooks?limit=5&offset=10&tag=a&tag=b";

    expect([...getRequestSearchParams(new Request(url))]).toEqual([
      ...new NextRequest(url).nextUrl.searchParams,
    ]);
  });
});

describe("stripBasePath", () => {
  test("returns the path as it is when the instance has no base path", () => {
    expect(stripBasePath("/api/v1/management/me", "")).toBe("/api/v1/management/me");
  });

  test.each([
    ["/app/api/v1/management/me", "/api/v1/management/me"],
    ["/app", "/"],
    ["/app/", "/"],
    // Only a whole leading segment is the base path, and it is removed once.
    ["/application/api/v1", "/application/api/v1"],
    ["/api/v1/app/surveys", "/api/v1/app/surveys"],
    ["/app/app/api", "/app/api"],
  ])("under the base path /app, %s is %s", (path, expected) => {
    expect(stripBasePath(path, "/app")).toBe(expected);
  });

  test.each(["/app/api/v1/client/workspace-1/responses", "/app", "/application/api/v1", "/api/v2/x"])(
    "gives what Next.js gives a proxy for %s",
    (path) => {
      const url = `https://app.example.com${path}`;
      const proxyRequest = new NextRequest(url, { nextConfig: { basePath: "/app" } });

      expect(stripBasePath(path, "/app")).toBe(proxyRequest.nextUrl.pathname);
    }
  );
});
