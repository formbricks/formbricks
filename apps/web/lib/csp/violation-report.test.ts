import { describe, expect, test } from "vitest";
import {
  isExtensionViolation,
  isPublicSurveyPage,
  redactRoute,
  toCspViolationReport,
} from "./violation-report";

const PAGE = { origin: "https://app.example.com", pathname: "/workspaces/cm1abc2def3/surveys" };

const violation = (overrides: Partial<SecurityPolicyViolationEvent> = {}) =>
  ({
    effectiveDirective: "img-src",
    disposition: "enforce",
    blockedURI: "https://cdn.example.net/a.png?secret=1",
    sample: "",
    sourceFile: "https://app.example.com/_next/static/chunks/a1.js",
    lineNumber: 2,
    columnNumber: 30,
    ...overrides,
  }) as SecurityPolicyViolationEvent;

describe("toCspViolationReport", () => {
  test("reduces the blocked URL to its origin and names our bundle with its position", () => {
    expect(toCspViolationReport(violation(), PAGE)).toEqual({
      directive: "img-src",
      disposition: "enforce",
      blocked: "https://cdn.example.net",
      sink: undefined,
      source: "/_next/static/chunks/a1.js:2:30",
      route: "/workspaces/*/surveys",
    });
  });

  test("keeps a Trusted Types sink and drops the page content after it", () => {
    const report = toCspViolationReport(
      violation({ blockedURI: "trusted-types-sink", sample: "Element innerHTML|<p>private answer" }),
      PAGE
    );
    expect(report).toMatchObject({ blocked: "trusted-types-sink", sink: "Element innerHTML" });
    expect(JSON.stringify(report)).not.toContain("private");
  });

  test("keeps the origin of a bundle served from elsewhere", () => {
    const report = toCspViolationReport(violation({ sourceFile: "https://other.example/js/tag.js" }), PAGE);
    expect(report.source).toBe("https://other.example/js/tag.js:2:30");
  });

  test("never names the page's own URL as the source", () => {
    const report = toCspViolationReport(
      violation({ sourceFile: "https://app.example.com/auth/reset?token=t0ken" }),
      PAGE
    );
    expect(report.source).toBe("document");
  });

  test.each([
    ["inline", "inline"],
    ["data", "data"],
    ["data:text/html,x", "data:"],
    ["not a url?token=1", "unknown"],
  ])("describes a blocked %s as %s", (blockedURI, blocked) => {
    expect(toCspViolationReport(violation({ blockedURI }), PAGE).blocked).toBe(blocked);
  });
});

describe("redactRoute", () => {
  test.each([
    ["/", "/"],
    ["/auth/forgot-password", "/auth/forgot-password"],
    ["/workspaces/cm1abc2def3/surveys/cm9xyz/edit", "/workspaces/*/surveys/*/edit"],
    ["/s/customer", "/s/*"],
    ["/S/customer", "/S/*"],
    ["/c/eyJhbGciOi.J9.abc", "/c/*"],
    ["/i/invitation", "/i/*"],
    ["/p/our-secret-launch", "/p/*"],
    ["/x/abcdefghijklmnopqrstuvwx", "/x/*"],
  ])("%s becomes %s", (pathname, expected) => {
    expect(redactRoute(pathname)).toBe(expected);
  });

  test("looks past the base path", () => {
    expect(redactRoute("/fb/c/token", "/fb")).toBe("/c/*");
    expect(isPublicSurveyPage("/fb/c/token", "/fb")).toBe(true);
    expect(isPublicSurveyPage("/auth/login")).toBe(false);
  });
});

test.each([
  [{ sourceFile: "chrome-extension://abc/content.js" }, true],
  [{ sourceFile: "moz-extension" }, true],
  [{ blockedURI: "safari-web-extension://abc" }, true],
  [{}, false],
])("recognises an extension's violation in %o: %s", (overrides, expected) => {
  expect(isExtensionViolation(violation(overrides))).toBe(expected);
});
