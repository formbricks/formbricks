import type { ErrorEvent } from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TCspBrowserState } from "@/lib/csp/browser-state";
import {
  MAX_REPORTS_PER_PAGE_LOAD,
  SURVEY_PAGE_SAMPLE_RATE,
  startCspViolationReporting,
  stripPageUrls,
} from "./report-csp-violations";

const captureEvent = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({ captureEvent }));

const violation = (blockedURI: string, overrides: Partial<SecurityPolicyViolationEvent> = {}) =>
  ({
    effectiveDirective: "img-src",
    disposition: "enforce",
    blockedURI,
    sample: "",
    sourceFile: "",
    ...overrides,
  }) as SecurityPolicyViolationEvent;

const openPage = (pathname: string, queue: SecurityPolicyViolationEvent[] = []): TCspBrowserState => {
  const state: TCspBrowserState = { queue };
  vi.stubGlobal("window", {
    __formbricksCsp: state,
    location: { origin: "https://app.example.com", pathname },
  });
  startCspViolationReporting();
  return state;
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startCspViolationReporting", () => {
  test("sends what was queued before it started, and what follows", () => {
    const state = openPage("/auth/login", [violation("https://a.example")]);
    expect(captureEvent).toHaveBeenCalledTimes(1);
    state.report?.(violation("https://b.example"));
    expect(captureEvent).toHaveBeenCalledTimes(2);
    expect(captureEvent.mock.calls[0][0]).toMatchObject({
      message: "CSP blocked https://a.example (img-src)",
      tags: { "csp.directive": "img-src", "csp.disposition": "enforce", "csp.route": "/auth/login" },
    });
  });

  test("sends each distinct violation once, up to the cap", () => {
    const state = openPage("/auth/login");
    state.report?.(violation("https://a.example/1"));
    state.report?.(violation("https://a.example/2"));
    expect(captureEvent).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 10; i++) state.report?.(violation(`https://host${i}.example`));
    expect(captureEvent).toHaveBeenCalledTimes(MAX_REPORTS_PER_PAGE_LOAD);
  });

  test("still sends what was blocked after a page full of report-only violations", () => {
    const state = openPage("/auth/login");
    for (let i = 0; i < 10; i++) {
      state.report?.(violation(`https://host${i}.example`, { disposition: "report" }));
    }
    captureEvent.mockClear();
    state.report?.(violation("https://a.example"));
    expect(captureEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "CSP blocked https://a.example (img-src)" })
    );
  });

  test("ignores browser extensions", () => {
    openPage("/auth/login", [violation("inline", { sourceFile: "chrome-extension://abc/x.js" })]);
    expect(captureEvent).not.toHaveBeenCalled();
  });

  test("samples public survey pages per page load, and no other page", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(SURVEY_PAGE_SAMPLE_RATE);
    const unsampled = openPage("/s/abc", [violation("https://a.example")]);
    unsampled.report?.(violation("https://b.example"));
    expect(captureEvent).not.toHaveBeenCalled();
    openPage("/auth/login", [violation("https://a.example")]);
    expect(captureEvent).toHaveBeenCalledTimes(1);

    random.mockReturnValue(SURVEY_PAGE_SAMPLE_RATE - 0.01);
    openPage("/s/abc", [violation("https://a.example")]);
    expect(captureEvent).toHaveBeenCalledTimes(2);
  });

  test("does nothing on a page without the bootstrap script", () => {
    vi.stubGlobal("window", { location: { origin: "https://app.example.com", pathname: "/" } });
    expect(startCspViolationReporting).not.toThrow();
  });
});

describe("stripPageUrls", () => {
  const event = {
    type: undefined,
    transaction: "/c/t0ken",
    breadcrumbs: [{ category: "navigation", data: { to: "/invite?token=t0ken" } }],
    request: {
      url: "https://app.example.com/auth/reset?token=t0ken",
      headers: { Referer: "https://app.example.com/c/t0ken", "User-Agent": "UA" },
    },
  } satisfies ErrorEvent;

  test("leaves no page URL in a violation's event, and keeps the browser", () => {
    const stripped = stripPageUrls({ ...event, tags: { "csp.route": "/c/*" } });
    expect(JSON.stringify(stripped)).not.toContain("t0ken");
    expect(stripped.transaction).toBe("/c/*");
    expect(stripped.request?.headers).toEqual({ "User-Agent": "UA" });
  });

  test("leaves every other event as it is", () => {
    expect(stripPageUrls(event)).toBe(event);
  });
});
