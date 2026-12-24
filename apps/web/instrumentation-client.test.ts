import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { isSafeHtml } from "@/lib/csp/safe-html";

vi.mock("@sentry/nextjs", () => ({ captureRouterTransitionStart: vi.fn() }));
vi.mock("@/lib/sentry/init-client-sentry", () => ({ initClientSentryFromRuntimeConfig: vi.fn() }));

describe("instrumentation-client", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("window", { __formbricksCsp: { queue: [] } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Our production CSP has no 'unsafe-eval'; with the JIT on, Zod probes `new Function("")` and every
  // app page reports a violation (ENG-3969).
  test("turns Zod's JIT off in the browser", async () => {
    expect(z.config().jitless).not.toBe(true);

    await import("./instrumentation-client");

    expect(z.config().jitless).toBe(true);
  });

  test("gives the Trusted Types default policy its markup check", async () => {
    await import("./instrumentation-client");

    expect(String(window.__formbricksCsp?.isSafeHtml)).toBe(String(isSafeHtml));
  });

  test("leaves the markup check for a bootstrap script that runs after it", async () => {
    vi.stubGlobal("window", {});

    await import("./instrumentation-client");

    expect(window.__formbricksCsp?.isSafeHtml).toBeTypeOf("function");
  });
});
