import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  codeAction,
  inMinutes,
  makeSurvey,
  makeUserState,
  makeWorkspaceState,
  pageViewAction,
} from "@/tests/fixtures";
import { type TEventHandler, createFakeRenderer, openPage, resetPage, settle } from "@/tests/page";

// The web shell's setup: what it saves, announces and adds to the page, on success and on failure.

/** A Pop-up with a Button and no survey, shown when `checkout` is tracked. */
const popupOnCheckout = {
  id: "popup-button",
  type: "popup",
  defaultLanguage: "en-US",
  languages: [{ default: true, enabled: true, language: { code: "en-US", alias: null } }],
  languageMatch: { keys: {}, bases: {} },
  surveyLanguageMatch: null,
  autoSelectLanguage: false,
  content: {
    sections: [
      {
        id: "s",
        background: { type: "none" },
        contentPosition: "middle",
        contentBackground: null,
        items: [{ id: "b", type: "button", label: { "en-US": "Join" } }],
      },
    ],
  },
  accessibleName: null,
  labels: { close: { "en-US": "Close" } },
  style: {
    width: 480,
    overlay: null,
    frame: {
      light: { backgroundColor: "#ffffff", textColor: "#0f172a", borderColor: null },
      dark: { backgroundColor: "#0b0f17", textColor: "#f8fafc", borderColor: null },
      borderRadius: 8,
      padding: { desktop: 24, phone: 16 },
    },
    headline: { light: "#0f172a", dark: "#f8fafc", fontSize: 24, fontWeight: 700 },
    text: { light: "#334155", dark: "#cbd5e1", fontSize: 14, fontWeight: 400 },
    button: {
      light: { backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null },
      dark: { backgroundColor: "#1e40af", textColor: "#ffffff", borderColor: null },
      desktop: { fontSize: 16, paddingX: 12, paddingY: 12 },
      phone: { fontSize: 16, paddingX: 12, paddingY: 12 },
      borderRadius: 8,
      fontWeight: 500,
    },
    pageFont: false,
    customCss: null,
  },
  survey: null,
  delaySeconds: 0,
  showOn: "action",
  triggers: ["checkout"],
  conditions: null,
  displayPercentage: null,
  startAt: null,
  endAt: null,
  closeOnClickOutside: true,
  destination: { type: "link", url: "https://example.com/beta" },
};

const workspaceWith = (...surveys: ReturnType<typeof makeSurvey>[]) =>
  makeWorkspaceState(surveys.length > 0 ? surveys : [makeSurvey("survey-1", codeAction("checkout"))]);

beforeEach(() => {
  resetPage();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("setup", () => {
  test.each([
    { method: "setup", status: 409, reason: "conflict" },
    { method: "setAttributes", status: 409, reason: "conflict" },
    { method: "setAttributes", status: 403, reason: "forbidden" },
  ])(
    "reports an Identify $reason from $method to the web application",
    async ({ method, status, reason }) => {
      const page = await openPage({ workspace: workspaceWith(), user: makeUserState({ userId: "user-1" }) });
      const failed = vi.fn<TEventHandler<"formbricks_user_update_failed">>();
      page.formbricks.on("formbricks_user_update_failed", failed);
      if (method === "setAttributes") await page.setup({ userId: "user-1" });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof page.server.fetch>((url, init) =>
          url.endsWith("/user")
            ? Promise.resolve(new Response("{}", { status }))
            : page.server.fetch(url, init)
        )
      );

      const attributes = { plan: "pro" };
      const submitted =
        method === "setup"
          ? page.setup({ userId: "user-1", attributes })
          : page.formbricks.setAttributes(attributes);

      await expect(submitted).resolves.toBeUndefined();
      expect(failed).toHaveBeenCalledExactlyOnceWith({ reason });
    }
  );

  test("fetches the workspace, saves it under formbricks-js and announces readiness", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    const onSetUp = vi.fn<TEventHandler<"formbricks_setup_successful">>();
    page.formbricks.on("formbricks_setup_successful", onSetUp);

    await page.setup();

    expect(page.server.requests).toEqual([
      // SDK Core asks for the Targeting list first (ADR 0101); this fake server is older than 6.3 and answers
      // 404, so SDK Core falls back to the environment.
      expect.objectContaining({
        method: "GET",
        url: expect.stringMatching(
          new RegExp(
            String.raw`^${APP_URL}/api/v2/client/${WORKSPACE_ID}/targeting\?sdk=web-shell&core=\d+\.\d+\.\d+$`
          )
        ),
      }),
      // SDK Core adds `?sdk=<platform>&core=<version>` to the environment request (spec section 3, Diagnostics).
      expect.objectContaining({
        method: "GET",
        url: expect.stringMatching(
          new RegExp(
            String.raw`^${APP_URL}/api/v1/client/${WORKSPACE_ID}/environment\?sdk=web-shell&core=\d+\.\d+\.\d+$`
          )
        ),
      }),
    ]);
    expect(page.saved()).toMatchObject({ workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    expect(onSetUp).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID });
    expect(window.dataLayer).toEqual([
      {
        event: "formbricks_setup_successful",
        formbricks: {
          workspaceId: WORKSPACE_ID,
          surveyId: null,
          responseId: null,
          finished: null,
          action: null,
          reason: null,
        },
      },
    ]);
  });

  test("a valid saved state sets up without a request", async () => {
    const first = await openPage({ workspace: workspaceWith() });
    await first.setup();
    await settle();
    const saved = localStorage.getItem("formbricks-js");

    resetPage();
    const second = await openPage({ workspace: workspaceWith(), saved });
    await second.setup();

    expect(second.server.requests).toEqual([]);
  });

  test("adds the live region once, and prefetches the renderer", async () => {
    const page = await openPage({ workspace: workspaceWith() });

    await page.setup();
    await page.setup();

    const liveRegions = document.querySelectorAll("#formbricks-live-region");
    expect(liveRegions).toHaveLength(1);
    expect(liveRegions[0].getAttribute("role")).toBe("status");
    expect(liveRegions[0].getAttribute("aria-live")).toBe("polite");
    const prefetches = document.querySelectorAll<HTMLLinkElement>('link[rel="prefetch"]');
    expect([...prefetches].map((link) => link.href)).toEqual([`${APP_URL}/js/surveys.umd.cjs?v=dev`]);
  });

  test("never prefetches the renderer for a visitor no survey can show to", async () => {
    const page = await openPage({ workspace: makeWorkspaceState([]) });

    await page.setup();
    await settle();

    expect(document.querySelector("#formbricks-live-region")).not.toBeNull();
    expect(document.querySelectorAll('link[rel="prefetch"]')).toHaveLength(0);
  });

  test("prefetch: false skips the prefetch, for a CSP that blocks it", async () => {
    const page = await openPage({ workspace: workspaceWith() });

    await page.setup({ prefetch: false });

    expect(document.querySelectorAll('link[rel="prefetch"]')).toHaveLength(0);
  });

  test("the old init shim still sets up, with apiHost and environmentId", async () => {
    const page = await openPage({ workspace: workspaceWith() });

    await page.formbricks.init({ environmentId: WORKSPACE_ID, apiHost: APP_URL });

    expect(page.saved()).toMatchObject({ workspaceId: WORKSPACE_ID, appUrl: APP_URL });
    expect(document.getElementById("formbricks-live-region")).not.toBeNull();
  });

  test("a failed setup resolves, logs, and adds nothing to the page", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => Promise.reject(new Error("offline")))
    );

    await expect(page.setup()).resolves.toBeUndefined();

    expect(document.getElementById("formbricks-live-region")).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  test("blocked storage reads as nothing saved, and setup still works", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const page = await openPage({ workspace: workspaceWith() });

    await page.setup();

    // The Targeting list's 404, then the environment.
    expect(page.server.requests).toHaveLength(2);
    expect(document.getElementById("formbricks-live-region")).not.toBeNull();
  });

  test("a setup for another server, which SDK Core refuses, leaves the Pop-up loading from the first", async () => {
    const workspace = makeWorkspaceState([], undefined, {
      actionClasses: [codeAction("checkout")],
      popups: [popupOnCheckout],
    });
    const page = await openPage({ workspace, hasTargetingList: true });
    await page.setup();

    await page.setup({ appUrl: "https://other.formbricks.test" });
    await page.formbricks.track("checkout");
    await settle();

    const script = document.head.querySelector<HTMLScriptElement>("script[src*='/js/sdk/web-popup.js']");
    expect(script?.src).toBe(`${APP_URL}/js/sdk/web-popup.js?v=dev`);
  });

  test("a first setup SDK Core refused doesn't keep its server for a later setup that recovers", async () => {
    const workspace = makeWorkspaceState([], undefined, {
      actionClasses: [codeAction("checkout")],
      popups: [popupOnCheckout],
    });
    const first = await openPage({ workspace, hasTargetingList: true });
    await first.setup();
    await settle();
    const saved = first.saved() as {
      workspace: { expiresAt: string; webShellExpiresAt?: string };
      targeting?: { expiresAt?: string };
    };
    saved.workspace.expiresAt = inMinutes(-1);
    saved.workspace.webShellExpiresAt = inMinutes(-1);
    if (saved.targeting) saved.targeting.expiresAt = inMinutes(-1);

    resetPage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const page = await openPage({ workspace, hasTargetingList: true, saved: JSON.stringify(saved) });
      await page.setup({ workspaceId: "", appUrl: "https://other.formbricks.test" });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(() => Promise.reject(new Error("offline")))
      );
      const setup = page.setup();
      await vi.advanceTimersByTimeAsync(15_000);
      await setup;
      vi.stubGlobal("fetch", vi.fn<typeof page.server.fetch>(page.server.fetch));
      await vi.advanceTimersByTimeAsync(60_000);

      await page.formbricks.track("checkout");
      await vi.advanceTimersByTimeAsync(0);

      const script = document.head.querySelector<HTMLScriptElement>("script[src*='/js/sdk/web-popup.js']");
      expect(script?.src).toBe(`${APP_URL}/js/sdk/web-popup.js?v=dev`);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a setup SDK Core's 60 s retry completes keeps its server against a later refused setup", async () => {
    const workspace = makeWorkspaceState([], undefined, {
      actionClasses: [codeAction("checkout")],
      popups: [popupOnCheckout],
    });
    const first = await openPage({ workspace, hasTargetingList: true });
    await first.setup();
    await settle();
    const saved = first.saved() as {
      workspace: { expiresAt: string; webShellExpiresAt?: string };
      targeting?: { expiresAt?: string };
    };
    saved.workspace.expiresAt = inMinutes(-1);
    saved.workspace.webShellExpiresAt = inMinutes(-1);
    if (saved.targeting) saved.targeting.expiresAt = inMinutes(-1);

    resetPage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const page = await openPage({ workspace, hasTargetingList: true, saved: JSON.stringify(saved) });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(() => Promise.reject(new Error("offline")))
      );
      const setup = page.setup();
      await vi.advanceTimersByTimeAsync(15_000);
      await setup;
      // A host handler that sets up again as soon as it hears of the recovered setup.
      page.formbricks.on("formbricks_setup_successful", () => {
        void page.setup({ appUrl: "https://other.formbricks.test" });
      });
      vi.stubGlobal("fetch", vi.fn<typeof page.server.fetch>(page.server.fetch));
      await vi.advanceTimersByTimeAsync(60_000);

      await page.setup({ appUrl: "https://other.formbricks.test" });
      await page.formbricks.track("checkout");
      await vi.advanceTimersByTimeAsync(0);

      const script = document.head.querySelector<HTMLScriptElement>("script[src*='/js/sdk/web-popup.js']");
      expect(script?.src).toBe(`${APP_URL}/js/sdk/web-popup.js?v=dev`);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a setup for another server while SDK Core retries the first one can't take the drawing file", async () => {
    const workspace = makeWorkspaceState([], undefined, {
      actionClasses: [codeAction("checkout")],
      popups: [popupOnCheckout],
    });
    const first = await openPage({ workspace, hasTargetingList: true });
    await first.setup();
    await settle();
    const saved = first.saved() as {
      workspace: { expiresAt: string; webShellExpiresAt?: string };
      targeting?: { expiresAt?: string };
    };
    saved.workspace.expiresAt = inMinutes(-1);
    saved.workspace.webShellExpiresAt = inMinutes(-1);
    if (saved.targeting) saved.targeting.expiresAt = inMinutes(-1);

    resetPage();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const page = await openPage({ workspace, hasTargetingList: true, saved: JSON.stringify(saved) });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(() => Promise.reject(new Error("offline")))
      );
      const setup = page.setup();
      await vi.advanceTimersByTimeAsync(15_000);
      await setup;
      // SDK Core took the first server before its refresh failed, so it refuses this one.
      await page.setup({ appUrl: "https://other.formbricks.test" });
      vi.stubGlobal("fetch", vi.fn<typeof page.server.fetch>(page.server.fetch));
      await vi.advanceTimersByTimeAsync(60_000);

      await page.formbricks.track("checkout");
      await vi.advanceTimersByTimeAsync(0);

      const script = document.head.querySelector<HTMLScriptElement>("script[src*='/js/sdk/web-popup.js']");
      expect(script?.src).toBe(`${APP_URL}/js/sdk/web-popup.js?v=dev`);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a setup SDK Core's 60 s recovery completes gets the page listeners, live region and first page check", async () => {
    const onCheckout = pageViewAction("On checkout", [{ value: "/checkout", rule: "contains" }]);
    const workspace = workspaceWith(makeSurvey("survey-1", onCheckout));
    const first = await openPage({ workspace });
    await first.setup();
    await settle();
    const saved = first.saved() as { workspace: { expiresAt: string } };
    saved.workspace.expiresAt = inMinutes(-1);

    resetPage();
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    window.history.replaceState(null, "", "/checkout");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const page = await openPage({ workspace, saved: JSON.stringify(saved) });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(() => Promise.reject(new Error("offline")))
      );
      const setup = page.setup();
      await vi.advanceTimersByTimeAsync(15_000);
      await setup;
      expect(document.getElementById("formbricks-live-region")).toBeNull();

      vi.stubGlobal("fetch", vi.fn<typeof page.server.fetch>(page.server.fetch));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(document.getElementById("formbricks-live-region")).not.toBeNull();
      expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
