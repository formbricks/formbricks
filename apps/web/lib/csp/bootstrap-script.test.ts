import { runInNewContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";
import { MAX_QUEUED_VIOLATIONS, buildCspBootstrapScript, getTrustedScripts } from "./bootstrap-script";
import type { TCspBrowserState } from "./browser-state";

const ORIGIN = "https://app.example.com";

interface TPolicyRules {
  createHTML: (value: string, type?: string, sink?: string) => string | null;
  createScriptURL: (value: string, type: string, sink: string) => string | null;
  createScript?: unknown;
}

/** Runs the script as the browser would, on a window holding only what it reads. */
const boot = (
  config: Partial<Parameters<typeof getTrustedScripts>[0]> = {},
  {
    trustedTypes = true,
    state,
    origin = ORIGIN,
  }: { trustedTypes?: boolean; state?: TCspBrowserState; origin?: string } = {}
) => {
  const listeners: ((event: unknown) => void)[] = [];
  const createPolicy = vi.fn<(name: string, rules: TPolicyRules) => void>();
  const window: Record<string, unknown> = {
    document: {
      baseURI: `${ORIGIN}/workspaces/w1/surveys`,
      addEventListener: (_: string, listener: (event: unknown) => void) => listeners.push(listener),
    },
    location: { origin: ORIGIN },
    origin,
    ...(state && { __formbricksCsp: state }),
    ...(trustedTypes && { trustedTypes: { createPolicy } }),
  };
  runInNewContext(buildCspBootstrapScript(getTrustedScripts({ basePath: "", ...config })), {
    window,
    URL,
  });
  return {
    state: window.__formbricksCsp as TCspBrowserState,
    violate: (event: unknown) => listeners.forEach((listener) => listener(event)),
    createPolicy,
    rules: createPolicy.mock.calls[0]?.[1],
  };
};

const SCRIPT_SINK = "HTMLScriptElement src";

describe("violations", () => {
  test("are queued until a reporter takes over, and then go straight to it", () => {
    const { state, violate } = boot();
    violate("first");
    expect(state.queue).toEqual(["first"]);

    const report = vi.fn();
    state.report = report;
    violate("second");
    expect(report).toHaveBeenCalledExactlyOnceWith("second");
    expect(state.queue).toEqual(["first"]);
  });

  test("stop queueing at the cap of their disposition, so reported ones cannot crowd out a blocked one", () => {
    const { state, violate } = boot();
    for (let i = 0; i <= MAX_QUEUED_VIOLATIONS; i++) violate({ disposition: "report" });
    expect(state.queue).toHaveLength(MAX_QUEUED_VIOLATIONS);

    for (let i = 0; i <= MAX_QUEUED_VIOLATIONS; i++) violate({ disposition: "enforce" });
    expect(state.queue.filter(({ disposition }) => disposition === "enforce")).toHaveLength(
      MAX_QUEUED_VIOLATIONS
    );
    expect(state.queue).toHaveLength(2 * MAX_QUEUED_VIOLATIONS);
  });

  test("are heard in a browser without Trusted Types", () => {
    const { state, violate, createPolicy } = boot({}, { trustedTypes: false });
    violate("first");
    expect(state.queue).toEqual(["first"]);
    expect(createPolicy).not.toHaveBeenCalled();
  });
});

describe("script URLs", () => {
  test.each([
    ["a chunk by path", "/_next/static/chunks/a.js?dpl=1"],
    ["a chunk by full URL", `${ORIGIN}/_next/static/chunks/a.js`],
    ["the SDK's own scripts", "/js/formbricks.umd.cjs"],
    ["PostHog's bundle", "/ingest/static/array.js"],
    ["Stripe", "https://js.stripe.com/v3/"],
    ["Cal.com's embed", "https://cal.com/embed.js"],
    ["reCAPTCHA's loader", "https://www.google.com/recaptcha/api.js?render=k"],
    ["reCAPTCHA's code", "https://www.gstatic.com/recaptcha/releases/x/recaptcha__en.js"],
  ])("allows %s", (_, url) => {
    expect(boot().rules.createScriptURL(url, "TrustedScriptURL", SCRIPT_SINK)).toBe(url);
  });

  test.each([
    ["an uploaded file", "/storage/w1/public/evil.js"],
    ["an uploaded file named like a chunk", "/storage/w1/public/_next/static/evil.js"],
    ["a path that climbs out of the build", "/_next/static/../../storage/w1/public/evil.js"],
    ["an encoded path that climbs out", "/_next/static/..%2f..%2fstorage/w1/public/evil.js"],
    ["the same with a backslash", "/_next/static/..%5c..%5cstorage/w1/public/evil.js"],
    ["another host", "https://evil.example/_next/static/a.js"],
    ["a host that only starts like a vendor's", "https://js.stripe.com.evil.example/v3/"],
    ["another path on a vendor's host", "https://www.google.com/complete/search?jsonp=alert"],
    ["another script of reCAPTCHA's site", "https://www.google.com/recaptcha/about/js/main.min.js"],
    ["a name that only starts like the loader's", "https://www.google.com/recaptcha/api.json"],
    ["a data URL", "data:text/javascript,alert(1)"],
    ["a blob run as a script", `blob:${ORIGIN}/1`],
    ["something that is no URL", "https://"],
  ])("refuses %s", (_, url) => {
    expect(boot().rules.createScriptURL(url, "TrustedScriptURL", SCRIPT_SINK)).toBeNull();
  });

  test("allows the page's own blob URLs for workers only", () => {
    const { rules } = boot();
    const allowed = `blob:${ORIGIN}/1`;
    for (const sink of ["Worker constructor", "SharedWorker constructor"]) {
      expect(rules.createScriptURL(allowed, "TrustedScriptURL", sink), sink).toBe(allowed);
    }
    expect(
      rules.createScriptURL("blob:https://evil.example/1", "TrustedScriptURL", "Worker constructor")
    ).toBeNull();
  });

  test("allows the remote config of our own PostHog project only", () => {
    const own = "/ingest/array/phc_own/config.js";
    const { rules } = boot({ posthogKey: "phc_own" });
    expect(rules.createScriptURL(own, "TrustedScriptURL", SCRIPT_SINK)).toBe(own);
    for (const [config, url] of [
      [{ posthogKey: "phc_own" }, "/ingest/array/phc_other/config.js"],
      [{}, own],
    ] as const) {
      expect(boot(config).rules.createScriptURL(url, "TrustedScriptURL", SCRIPT_SINK)).toBeNull();
    }
  });

  test("allows a sandboxed frame's own blob workers", () => {
    const { rules } = boot({}, { origin: "null" });
    expect(rules.createScriptURL("blob:null/1", "TrustedScriptURL", "Worker constructor")).toBe(
      "blob:null/1"
    );
    expect(boot().rules.createScriptURL("blob:null/1", "TrustedScriptURL", "Worker constructor")).toBeNull();
  });

  test("follows the base path, the asset CDN and the configured Formbricks instance", () => {
    const { rules } = boot({
      basePath: "/fb",
      assetPrefixUrl: "https://CDN.example.com:443/build/",
      formbricksAppUrl: "https://surveys.example.com",
    });
    const check = (url: string) => rules.createScriptURL(url, "TrustedScriptURL", SCRIPT_SINK);
    for (const url of [
      "/fb/_next/static/a.js",
      "https://cdn.example.com/build/_next/static/a.js",
      "https://surveys.example.com/js/formbricks.umd.cjs",
    ]) {
      expect(check(url), url).toBe(url);
    }
    expect(check("/_next/static/a.js")).toBeNull();
    expect(check("https://cdn.example.com/other/a.js")).toBeNull();
  });
});

describe("HTML", () => {
  test("passes text and React's empty script through without the checker", () => {
    const { rules } = boot();
    for (const html of ["", " ", "a > b && c", "<script></script>"]) {
      expect(rules.createHTML(html)).toBe(html);
    }
  });

  test("returns checked markup unchanged, and refuses the rest", () => {
    const { rules, state } = boot();
    expect(rules.createHTML("<p>x</p>")).toBeNull();
    state.isSafeHtml = (html) => html === "<p>x</p>";
    expect(rules.createHTML("<p>x</p>")).toBe("<p>x</p>");
    expect(rules.createHTML("<p>y</p>")).toBeNull();
  });

  test("refuses document.write, which can split a handler over pieces that each look safe", () => {
    const { rules, state } = boot();
    state.isSafeHtml = () => true;
    for (const sink of ["Document write", "Document writeln"]) {
      expect(rules.createHTML("<img ", "TrustedHTML", sink), sink).toBeNull();
      expect(rules.createHTML(" onerror=alert(1) ", "TrustedHTML", sink), sink).toBeNull();
    }
    expect(rules.createHTML("<p>x</p>", "TrustedHTML", "Element innerHTML")).toBe("<p>x</p>");
  });

  test("uses the checker of a bundle that ran before the script", () => {
    const { rules } = boot({}, { state: { queue: [], isSafeHtml: () => true } });
    expect(rules.createHTML("<p>x</p>")).toBe("<p>x</p>");
  });

  test("refuses markup the checker fails on, instead of throwing at whoever set it", () => {
    const { rules, state } = boot();
    state.isSafeHtml = () => {
      throw new Error("checker failed");
    };
    expect(rules.createHTML("<p>x</p>")).toBeNull();
  });

  test("has no way to turn a string into code", () => {
    expect(boot().rules.createScript).toBeUndefined();
  });
});

// The browser ends an inline script at the first `</script`, wherever in the code it stands.
test("holds nothing that closes its own tag, whatever URLs are configured", () => {
  expect(buildCspBootstrapScript(["https://x/</script><script>alert(1)//"])).not.toMatch(/<\/script/i);
});
