// @vitest-environment jsdom
import type * as SentryModule from "@sentry/nextjs";
import { createRequire } from "node:module";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SENTRY_CLIENT_RUNTIME_CONFIG_KEY } from "@/lib/sentry/client-runtime-config";
import { renderHyperlinkedContent } from "@/modules/analysis/utils";

// The real browser SDK with only the network stubbed: what the SDK adds to an event, and what Replay
// records, is the subject. Outside a browser bundler `@sentry/nextjs` resolves to its server build. The
// SDK keeps one client and one Replay per page, so every test loads it afresh.
const loadBrowserSdk = () => {
  const require = createRequire(import.meta.url);
  for (const id of Object.keys(require.cache)) {
    if (id.includes(`${path.sep}@sentry${path.sep}`)) delete require.cache[id];
  }
  const packageRoot = path.dirname(require.resolve("@sentry/nextjs/package.json"));
  return require(path.join(packageRoot, "build/cjs/client/index.js")) as typeof SentryModule;
};

const TOKEN = "q8Zk3vT1xN2yR5wP7mC4bA";
const APP_PAGE = "/workspaces/cm9zr4t2b000208l8h2m1aq3c/surveys";

const CREDENTIAL_PAGES = [
  `/c/${TOKEN}`,
  `/i/${TOKEN}`,
  `/preview/${TOKEN}`,
  `/invite?token=${TOKEN}`,
  `/auth/forgot-password/reset?token=${TOKEN}`,
  `/verify-email-change?token=${TOKEN}`,
  `/s/cm9zr4t2b000208l8h2m1aq3c?verify=${TOKEN}`,
];

const decoder = new TextDecoder();
let sent: string[] = [];

const startOn = async (page: string): Promise<typeof SentryModule> => {
  window.history.replaceState(null, "", page);
  window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = { dsn: "https://key@sentry.example.com/1" };
  const { initClientSentryFromRuntimeConfig } = await import("@/lib/sentry/init-client-sentry");
  initClientSentryFromRuntimeConfig();
  return import("@sentry/nextjs");
};

const waitForReplay = (Sentry: typeof SentryModule) =>
  vi.waitFor(() => expect(Sentry.getReplay()?.getRecordingMode()).toBe("session"));

/** Replay holds back a session shorter than five seconds, so the clock moves on first. */
const flushReplay = async (Sentry: typeof SentryModule) => {
  const later = Date.now() + 6000;
  vi.spyOn(Date, "now").mockReturnValue(later);
  await Sentry.getReplay()?.flush();
};

const sentReplays = () => sent.filter((envelope) => envelope.includes('"type":"replay_event"'));

beforeEach(() => {
  vi.resetModules();
  vi.doMock("@sentry/nextjs", loadBrowserSdk);
  sent = [];
  // Replay does not start under Node unless the process looks like an Electron renderer.
  Object.defineProperty(process, "type", { value: "renderer", configurable: true });
  // Every session is sampled, so Replay records and sends without waiting for an error.
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      const body = init.body as string | Uint8Array;
      sent.push(typeof body === "string" ? body : decoder.decode(body));
      return Promise.resolve(new Response("{}", { status: 200 }));
    })
  );
});

afterEach(async () => {
  const Sentry = await import("@sentry/nextjs");
  await Sentry.getReplay()?.stop({ flush: false });
  await Sentry.close();
  // What the SDK leaves on the page: its scopes, with their event processors, and the patched history.
  Reflect.deleteProperty(globalThis, "__SENTRY__");
  Reflect.deleteProperty(window.history, "pushState");
  Reflect.deleteProperty(window.history, "replaceState");
  Reflect.deleteProperty(process, "type");
  sessionStorage.clear();
  document.body.innerHTML = "";
  vi.doUnmock("@sentry/nextjs");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("credentials in page URLs and the browser SDK", () => {
  test.each(CREDENTIAL_PAGES)("an error on %s is reported without the token", async (page) => {
    const Sentry = await startOn(page);

    Sentry.captureException(new Error("boom"));
    window.history.pushState(null, "", "/auth/login");
    Sentry.captureException(new Error("later"));
    await Sentry.flush();

    const errors = sent.filter((envelope) => envelope.includes('"type":"event"'));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("[redacted]");
    // The navigation breadcrumb names the page that was left.
    expect(errors[1]).toContain('"category":"navigation"');
    expect(sent.join("\n")).not.toContain(TOKEN);
  });

  test("Replay records an app page, without query values in its own entries", async () => {
    const Sentry = await startOn(APP_PAGE);
    await waitForReplay(Sentry);

    window.history.pushState(null, "", `${APP_PAGE}?search=private-term`);
    await flushReplay(Sentry);

    await vi.waitFor(() => expect(sentReplays().length).toBeGreaterThan(0));
    expect(sent.join("\n")).toContain("replay_recording");
    expect(sent.join("\n")).toContain("navigation.push");
    expect(sent.join("\n")).not.toContain("private-term");
  });

  test("Replay records an app page without the targets of links that can hold a credential", async () => {
    document.body.innerHTML = [
      ...[...CREDENTIAL_PAGES, `/api/auth/reset-password/${TOKEN}`].map(
        (page) => `<a href="https://app.example.com${page}">link</a>`
      ),
      // A respondent's own link: its secret is in a path no selector knows.
      renderToStaticMarkup(renderHyperlinkedContent(`https://hooks.example.com/services/${TOKEN}`)),
      '<a href="https://app.example.com/docs">docs</a>',
    ].join("");
    const Sentry = await startOn(APP_PAGE);
    await waitForReplay(Sentry);

    await flushReplay(Sentry);

    await vi.waitFor(() => expect(sentReplays().length).toBeGreaterThan(0));
    expect(sent.join("\n")).toContain("https://app.example.com/docs");
    expect(sent.join("\n")).not.toContain(TOKEN);
  });

  test("Replay sends nothing once a client-side navigation reaches a credential page", async () => {
    const Sentry = await startOn(APP_PAGE);
    await waitForReplay(Sentry);

    window.history.pushState(null, "", `/invite?token=${TOKEN}`);
    await flushReplay(Sentry);
    window.history.pushState(null, "", APP_PAGE);

    await vi.waitFor(() => expect(Sentry.getReplay()?.getRecordingMode()).toBeUndefined());
    expect(sentReplays()).toEqual([]);
    expect(sent.join("\n")).not.toContain(TOKEN);
  });

  test("Replay skips a credential page and starts after leaving it", async () => {
    const Sentry = await startOn(`/auth/login?callbackUrl=%2Finvite%3Ftoken%3D${TOKEN}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(Sentry.getReplay()).toBeUndefined();

    window.history.pushState(null, "", APP_PAGE);
    await waitForReplay(Sentry);
    await flushReplay(Sentry);

    await vi.waitFor(() => expect(sentReplays().length).toBeGreaterThan(0));
    expect(sent.join("\n")).not.toContain(TOKEN);
  });
});
