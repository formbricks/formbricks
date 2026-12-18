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
import { createFakeRenderer, openPage, resetPage, settle } from "@/tests/page";

// The web shell's setup: what it saves, announces and adds to the page, on success and on failure.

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
      const failed = vi.fn();
      page.formbricks.on("formbricks_user_update_failed", failed);
      if (method === "setAttributes") await page.setup({ userId: "user-1" });
      vi.stubGlobal(
        "fetch",
        vi.fn((url: string, init?: { method?: string; body?: string }) =>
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
    const onSetUp = vi.fn();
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
      vi.fn(() => Promise.reject(new Error("offline")))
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
        vi.fn(() => Promise.reject(new Error("offline")))
      );
      const setup = page.setup();
      await vi.advanceTimersByTimeAsync(15_000);
      await setup;
      expect(document.getElementById("formbricks-live-region")).toBeNull();

      vi.stubGlobal("fetch", vi.fn(page.server.fetch));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(document.getElementById("formbricks-live-region")).not.toBeNull();
      expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
