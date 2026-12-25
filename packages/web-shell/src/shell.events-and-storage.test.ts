import { describe, expect, test, vi } from "vitest";
import {
  APP_URL,
  WORKSPACE_ID,
  inMinutes,
  makeSurvey,
  makeUserState,
  pageViewAction,
} from "@/tests/fixtures";
import { type TEventHandler, createFakeRenderer, lastRender, openPage, settle } from "@/tests/page";
import { workspaceWith } from "./__mocks__/shell-setup";

describe("nonce", () => {
  test("a nonce set before the renderer loads is handed to it when it is ready", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    page.formbricks.setNonce("abc123");
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    document.querySelector('script[src*="surveys.umd.cjs"]')?.dispatchEvent(new Event("load"));
    await settle();

    expect(window.__formbricksNonce).toBe("abc123");
    expect(renderer.setNonce).toHaveBeenCalledWith("abc123");
  });

  test("a nonce set after the renderer loaded goes to it right away", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith() });

    page.formbricks.setNonce("later");

    expect(renderer.setNonce).toHaveBeenCalledWith("later");
  });
});

describe("identify", () => {
  test("setUserId, setEmail and setAttribute go to the user endpoint, and the contact is saved", async () => {
    const user = makeUserState({ userId: "user-1", contactId: "contact-1" });
    const page = await openPage({ workspace: workspaceWith(), user });
    await page.setup();

    await page.formbricks.setUserId("user-1");
    await page.formbricks.setEmail("ada@example.com");
    await page.formbricks.setAttribute("plan", "pro");

    const userRequests = page.server.requests.filter((request) => request.url.endsWith("/user"));
    expect(userRequests[0]).toMatchObject({ url: `${APP_URL}/api/v2/client/${WORKSPACE_ID}/user` });
    const bodies = userRequests.map((request) => JSON.parse(request.body ?? "{}") as Record<string, unknown>);
    expect(bodies[0]).toMatchObject({ userId: "user-1" });
    expect(bodies.at(-1)).toMatchObject({ userId: "user-1", attributes: { plan: "pro" } });
    expect(bodies.some((body) => JSON.stringify(body).includes("ada@example.com"))).toBe(true);
    expect(page.saved()).toMatchObject({ user: { data: { userId: "user-1", contactId: "contact-1" } } });
  }, 10_000);
});

describe("page views", () => {
  const onCheckout = pageViewAction("On checkout", [{ value: "/checkout", rule: "contains" }]);

  test("the page's first view is checked after setup", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    window.history.replaceState(null, "", "/checkout");
    const page = await openPage({ workspace: workspaceWith(makeSurvey("survey-1", onCheckout)) });

    await page.setup();
    await settle();

    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);
  });

  test("an SPA navigation and registerRouteChange() check the new page", async () => {
    const renderer = createFakeRenderer();
    window.formbricksSurveys = renderer;
    const page = await openPage({ workspace: workspaceWith(makeSurvey("survey-1", onCheckout)) });
    await page.setup();
    await settle();
    expect(renderer.renderSurvey).not.toHaveBeenCalled();

    window.history.pushState(null, "", "/checkout");
    await settle();
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(1);

    lastRender(renderer).onClose();
    await settle();
    await page.formbricks.registerRouteChange();
    await settle();
    expect(renderer.renderSurvey).toHaveBeenCalledTimes(2);
  });
});

describe("events", () => {
  test("off() stops a handler, and a throwing handler does not stop the next one", async () => {
    window.formbricksSurveys = createFakeRenderer();
    const page = await openPage({ workspace: workspaceWith() });
    const removed = vi.fn<TEventHandler<"formbricks_action_tracked">>();
    const throwing = vi.fn<TEventHandler<"formbricks_action_tracked">>(() => {
      throw new Error("host bug");
    });
    const after = vi.fn<TEventHandler<"formbricks_action_tracked">>();
    page.formbricks.on("formbricks_action_tracked", removed);
    page.formbricks.on("formbricks_action_tracked", throwing);
    page.formbricks.on("formbricks_action_tracked", after);
    page.formbricks.off("formbricks_action_tracked", removed);
    await page.setup();

    await page.formbricks.track("checkout");

    expect(removed).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledWith({ action: "checkout" });
    expect(console.error).toHaveBeenCalledWith(
      'Formbricks: a "formbricks_action_tracked" event handler threw',
      expect.any(Error)
    );
  });

  test("a method called from inside a handler still runs", async () => {
    window.formbricksSurveys = createFakeRenderer();
    const page = await openPage({ workspace: workspaceWith() });
    const tracked = vi.fn<TEventHandler<"formbricks_action_tracked">>();
    page.formbricks.on("formbricks_action_tracked", tracked);
    page.formbricks.on("formbricks_setup_successful", () => {
      void page.formbricks.track("checkout");
    });

    await page.setup();
    await settle();

    expect(tracked).toHaveBeenCalledWith({ action: "checkout" });
  });

  test("a formbricks_setup_successful subscriber added after setup is called once, right away", async () => {
    window.formbricksSurveys = createFakeRenderer();
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await settle();

    const late = vi.fn<TEventHandler<"formbricks_setup_successful">>();
    page.formbricks.on("formbricks_setup_successful", late);
    await page.setup();
    await settle();

    expect(late).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID });
  });

  test("a forced setup that fails takes the readiness replay back", async () => {
    window.formbricksSurveys = createFakeRenderer();
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await settle();

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => Promise.reject(new TypeError("offline")))
    );
    await page.setup({ workspaceId: "clotherworkspace000000000", force: true });
    await settle();
    const late = vi.fn<TEventHandler<"formbricks_setup_successful">>();
    page.formbricks.on("formbricks_setup_successful", late);

    expect(late).not.toHaveBeenCalled();
  });

  test("a formbricks_setup_successful subscriber added from a dataLayer push is called once", async () => {
    window.formbricksSurveys = createFakeRenderer();
    const page = await openPage({ workspace: workspaceWith() });
    const late = vi.fn<TEventHandler<"formbricks_setup_successful">>();
    const dataLayer: Record<string, unknown>[] = [];
    dataLayer.push = (...entries) => {
      if (entries.some((entry) => entry.event === "formbricks_setup_successful")) {
        page.formbricks.on("formbricks_setup_successful", late);
      }
      return Array.prototype.push.apply(dataLayer, entries);
    };
    window.dataLayer = dataLayer;

    await page.setup();
    await settle();

    expect(late).toHaveBeenCalledTimes(1);
  });

  test("a failed setup reaches on() and the dataLayer with its reason, and readiness is never replayed", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    const failed = vi.fn<TEventHandler<"formbricks_setup_failed">>();
    page.formbricks.on("formbricks_setup_failed", failed);

    await page.setup({ appUrl: "" });
    await settle();
    const late = vi.fn<TEventHandler<"formbricks_setup_successful">>();
    page.formbricks.on("formbricks_setup_successful", late);

    expect(failed).toHaveBeenCalledWith({ reason: "missing_field" });
    expect(window.dataLayer).toContainEqual({
      event: "formbricks_setup_failed",
      formbricks: expect.objectContaining({ reason: "missing_field", workspaceId: null }),
    });
    expect(late).not.toHaveBeenCalled();
  });

  test("in debug mode a late formbricks_debug subscriber first gets what already happened", async () => {
    window.history.replaceState(null, "", "/?formbricksDebug=true");
    window.formbricksSurveys = createFakeRenderer();
    // A server older than 6.3: debug mode sends no header that needs a CORS preflight, so the browser
    // shows SDK Core the `/targeting` 404 and it falls back to `/environment`.
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();
    await page.formbricks.track("checkout");
    await settle();

    const debug = vi.fn<TEventHandler<"formbricks_debug">>();
    page.formbricks.on("formbricks_debug", debug);

    expect(debug).toHaveBeenCalledWith(expect.objectContaining({ surveyId: "survey-1", outcome: "shown" }));
    expect(window.dataLayer?.some((entry) => entry.event === "formbricks_debug")).toBe(false);
  });
});

describe("logs", () => {
  test("debug lines stay hidden outside debug mode", async () => {
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();

    expect(console.log).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
  });

  test("debug mode logs SDK Core's lines and the bundled version", async () => {
    window.history.replaceState(null, "", "/?formbricksDebug=true");
    // A server older than 6.3: debug mode sends no header that needs a CORS preflight, so the browser
    // shows SDK Core the `/targeting` 404 and it falls back to `/environment`.
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();

    expect(console.info).toHaveBeenCalledWith(
      expect.stringMatching(/\[INFO\] - SDK Core \d+\.\d+\.\d+ \(bundled\), protocol 1$/)
    );
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("[DEBUG] - Set up complete"));
  });

  test("logs only errors by default, like the old JS Core", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = await openPage({ workspace: workspaceWith() });

    // A call before setup logs a warning, which the default level hides.
    await expect(page.formbricks.track("checkout")).resolves.toBeUndefined();
    expect(console.warn).not.toHaveBeenCalled();

    // A setup the server refuses logs an error, which it shows.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() =>
        Promise.resolve(new Response(JSON.stringify({ code: "forbidden" }), { status: 403 }))
      )
    );
    await page.setup();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("[ERROR] - Authorization error"));
  });

  test("a call before setup warns in debug mode and resolves", async () => {
    window.history.replaceState(null, "", "/?formbricksDebug=true");
    const page = await openPage({ workspace: workspaceWith() });

    await expect(page.formbricks.track("checkout")).resolves.toBeUndefined();

    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[WARN] - Setup not complete."));
  });
});

describe("storage", () => {
  test("logout keeps the workspace and drops the user", async () => {
    const page = await openPage({
      workspace: workspaceWith(),
      user: makeUserState({ userId: "user-1", contactId: "contact-1" }, inMinutes(30)),
    });
    await page.setup({ userId: "user-1" });
    await settle();

    await page.formbricks.logout();

    expect(page.saved()).toMatchObject({ workspaceId: WORKSPACE_ID, user: { data: { userId: null } } });
  });

  test("a failed write is logged, and the SDK keeps working", async () => {
    window.formbricksSurveys = createFakeRenderer();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const page = await openPage({ workspace: workspaceWith() });
    await page.setup();

    await page.formbricks.track("checkout");
    await settle();

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Could not save the SDK's state"));
    expect(window.formbricksSurveys.renderSurvey).toHaveBeenCalled();
  });
});
