import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, test } from "vitest";
import { isChromeIosLinkSurveyStackOverflow } from "./chrome-ios-stack-overflow-noise";

const PAGE_URL = "https://app.formbricks.com/s/cmtubxj5k0co901w847smo1bv?q1_blocker=price&skipPrefilled=true";
const CHROME_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.8127 Mobile/15E148 Safari/604.1";
const GOOGLE_APP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/440.2.984637025 Mobile/15E148 Safari/604.1";
const SAFARI_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1";

const pageFrame = (fn: string) => ({ filename: "app:///s/cmtubxj5k0co901w847smo1bv", function: fn });

// Shaped like FORMBRICKS-1H4: two functions recursing, every frame on the page URL.
const stackOverflow = ({
  frames = [pageFrame("Ck"), pageFrame("Ak"), pageFrame("Ck")],
  userAgent = CHROME_IOS,
  url = PAGE_URL,
  type = "RangeError",
}: {
  frames?: { filename: string; function?: string }[];
  userAgent?: string;
  url?: string;
  type?: string;
} = {}): ErrorEvent => ({
  type: undefined,
  exception: { values: [{ type, value: "Maximum call stack size exceeded.", stacktrace: { frames } }] },
  request: { url, headers: { "User-Agent": userAgent } },
});

describe("isChromeIosLinkSurveyStackOverflow", () => {
  test("drops it in Chrome for iOS on a link survey", () => {
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow())).toBe(true);
  });

  test("drops it on a link survey under a base path", () => {
    const basePathFrame = (fn: string) => ({
      filename: "app:///base/s/cmtubxj5k0co901w847smo1bv",
      function: fn,
    });
    const event = stackOverflow({
      url: "https://host.example/base/s/cmtubxj5k0co901w847smo1bv",
      frames: [basePathFrame("Ck"), basePathFrame("Ak")],
    });
    expect(isChromeIosLinkSurveyStackOverflow(event)).toBe(true);
  });

  test("drops it under a base path once the SDK has stripped the base path from frames", () => {
    const event = stackOverflow({ url: "https://host.example/base/s/cmtubxj5k0co901w847smo1bv" });
    expect(isChromeIosLinkSurveyStackOverflow(event)).toBe(true);
  });

  test("drops it in the Google app on iOS", () => {
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ userAgent: GOOGLE_APP }))).toBe(true);
  });

  test("drops it when frames still carry the raw page URL", () => {
    const frames = [{ filename: "https://app.formbricks.com/s/cmtubxj5k0co901w847smo1bv", function: "Ck" }];
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ frames }))).toBe(true);
  });

  test("keeps it when a raw frame is on another origin", () => {
    const frames = [{ filename: "https://other.example/s/cmtubxj5k0co901w847smo1bv", function: "Ck" }];
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ frames }))).toBe(false);
  });

  test("keeps it when another exception rides along", () => {
    const event = stackOverflow();
    event.exception?.values?.push({
      type: "TypeError",
      value: "x is undefined",
      stacktrace: { frames: [pageFrame("Ck")] },
    });
    expect(isChromeIosLinkSurveyStackOverflow(event)).toBe(false);
  });

  test("keeps a RangeError that only contains the overflow message", () => {
    const event = stackOverflow();
    const [value] = event.exception?.values ?? [];
    value.value = "Wrapped: Maximum call stack size exceeded.";
    expect(isChromeIosLinkSurveyStackOverflow(event)).toBe(false);
  });

  test("keeps it in Safari", () => {
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ userAgent: SAFARI_IOS }))).toBe(false);
  });

  test("keeps it off link surveys", () => {
    const frames = [{ filename: "app:///workspaces/abc/surveys", function: "Ck" }];
    expect(
      isChromeIosLinkSurveyStackOverflow(
        stackOverflow({ url: "https://app.formbricks.com/workspaces/abc/surveys", frames })
      )
    ).toBe(false);
  });

  test("keeps it when a frame is in a real script file", () => {
    const frames = [pageFrame("Ck"), { filename: "app:///js/surveys.umd.cjs", function: "render" }];
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ frames }))).toBe(false);
  });

  test("keeps it when there is no stack", () => {
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ frames: [] }))).toBe(false);
  });

  test("keeps other errors", () => {
    expect(isChromeIosLinkSurveyStackOverflow(stackOverflow({ type: "TypeError" }))).toBe(false);
  });
});
