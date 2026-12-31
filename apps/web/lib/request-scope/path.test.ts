import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { getRequestPathname, getRequestSearchParams } from "./path";

describe("getRequestPathname", () => {
  test("returns the path as it is when the instance has no base path", () => {
    const request = new Request("https://app.example.com/api/v1/management/me?x=1");

    expect(getRequestPathname(request, "")).toBe("/api/v1/management/me");
  });

  test.each([
    ["/app/api/v1/management/me", "/api/v1/management/me"],
    ["/app", "/"],
    ["/app/", "/"],
    // Only a whole leading segment is the base path.
    ["/application/api/v1", "/application/api/v1"],
    ["/api/v1/app/surveys", "/api/v1/app/surveys"],
    ["/app/app/api", "/app/api"],
  ])("under the base path /app, %s is %s", (path, expected) => {
    expect(getRequestPathname(new Request(`https://app.example.com${path}`), "/app")).toBe(expected);
  });

  test.each([
    "/app/api/v1/client/workspace-1/responses",
    "/app",
    "/application/api/v1",
    "/api/v2/management/surveys",
    "/app/s/survey%20id",
  ])("gives what nextUrl.pathname gives for %s", (path) => {
    const url = `https://app.example.com${path}?limit=5`;
    const nextRequest = new NextRequest(url, { nextConfig: { basePath: "/app" } });

    expect(getRequestPathname(new Request(url), "/app")).toBe(nextRequest.nextUrl.pathname);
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
