import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SENTRY_CLIENT_RUNTIME_CONFIG_KEY } from "@/lib/sentry/client-runtime-config";

const mockInit = vi.hoisted(() => vi.fn());
const mockAddIntegration = vi.hoisted(() => vi.fn());
const mockAddEventProcessor = vi.hoisted(() => vi.fn());
const mockReplayIntegration = vi.hoisted(() => vi.fn(() => ({ name: "Replay" })));

vi.mock("@sentry/nextjs", () => ({
  init: mockInit,
  addIntegration: mockAddIntegration,
  addEventProcessor: mockAddEventProcessor,
  replayIntegration: mockReplayIntegration,
}));

const CONFIG = { dsn: "https://key@sentry.example.com/1", release: "1.2.3", environment: "production" };

const importInit = async () => {
  const { initClientSentryFromRuntimeConfig } = await import("@/lib/sentry/init-client-sentry");
  return initClientSentryFromRuntimeConfig;
};

describe("initClientSentryFromRuntimeConfig", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubGlobal("window", {
      origin: "https://app.example.com",
      location: { href: "https://app.example.com/auth/login" },
    });
    // An already-loaded page unless a test says otherwise.
    vi.stubGlobal("document", { readyState: "complete" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("initializes immediately when the layout injected the config first", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockInit).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: CONFIG.dsn,
        release: CONFIG.release,
        environment: CONFIG.environment,
      })
    );
  });

  test("initializes as soon as the config is assigned when it lands after the bundle", async () => {
    (await importInit())();

    expect(mockInit).not.toHaveBeenCalled();

    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY]).toEqual(CONFIG);
  });

  test("stays disabled while no config is injected", async () => {
    (await importInit())();

    expect(mockInit).not.toHaveBeenCalled();
  });

  test("ignores a config without a DSN", async () => {
    (await importInit())();

    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = { dsn: "" };

    expect(mockInit).not.toHaveBeenCalled();
  });

  test("initializes only once when the config is assigned repeatedly", async () => {
    (await importInit())();

    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    expect(mockInit).toHaveBeenCalledTimes(1);
  });

  test("keeps error reporting without propagating trace headers from an opaque origin", async () => {
    vi.stubGlobal("window", { origin: "null" });
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    expect(mockInit).toHaveBeenCalledWith(
      expect.objectContaining({ dsn: CONFIG.dsn, tracePropagationTargets: [] })
    );
  });

  test("preserves tracing, replay sampling and privacy options", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    expect(mockInit).toHaveBeenCalledWith(
      expect.objectContaining({
        tracesSampleRate: 0,
        replaysOnErrorSampleRate: 1.0,
        replaysSessionSampleRate: 0.1,
        debug: false,
        sendClientReports: false,
      })
    );
    // Without either option the SDK keeps its PII-off defaults (no user info, IP, cookies or bodies).
    const options = mockInit.mock.calls[0][0] as Record<string, unknown>;
    expect(options).not.toHaveProperty("tracePropagationTargets");
    expect(options).not.toHaveProperty("sendDefaultPii");
    expect(options).not.toHaveProperty("dataCollection");
  });

  test("leaves the real SDK collecting what sendDefaultPii: false collected", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;
    (await importInit())();
    const { sendDefaultPii, dataCollection } = mockInit.mock.calls[0][0] as Record<string, unknown>;

    // The real SDK resolves the data-collection options the same way in the browser and in Node.
    const { NodeClient, defaultStackParser } =
      await vi.importActual<typeof import("@sentry/nextjs")>("@sentry/nextjs");
    const resolve = (options: Record<string, unknown>) =>
      new NodeClient({
        integrations: [],
        stackParser: defaultStackParser,
        transport: () => ({ send: () => Promise.resolve({}), flush: () => Promise.resolve(true) }),
        ...options,
      }).getDataCollectionOptions();

    const collected = resolve({ sendDefaultPii, dataCollection });
    expect(collected).toEqual(resolve({ sendDefaultPii: false }));
    expect(collected.userInfo).toBe(false);
    expect(collected.httpBodies).toEqual([]);
  });

  test("adds Replay once the page is idle instead of at init", async () => {
    let runIdle = () => {};
    window.requestIdleCallback = vi.fn((callback: IdleRequestCallback) => {
      runIdle = () => callback({} as IdleDeadline);
      return 1;
    });
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    expect(mockReplayIntegration).not.toHaveBeenCalled();
    expect(mockAddIntegration).not.toHaveBeenCalled();

    runIdle();

    await vi.waitFor(() => expect(mockAddIntegration).toHaveBeenCalledWith({ name: "Replay" }));
    expect(mockReplayIntegration).toHaveBeenCalledWith(
      expect.objectContaining({ maskAllText: true, blockAllMedia: true })
    );
  });

  test("still adds Replay where requestIdleCallback is missing", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    await vi.waitFor(() => expect(mockAddIntegration).toHaveBeenCalledWith({ name: "Replay" }));
  });

  test("waits for the page's load event before scheduling Replay", async () => {
    vi.stubGlobal("document", { readyState: "loading" });
    let fireLoad = () => {};
    window.addEventListener = vi.fn((_type: string, listener: EventListenerOrEventListenerObject) => {
      fireLoad = () => (listener as EventListener)(new Event("load"));
    }) as Window["addEventListener"];
    window.requestIdleCallback = vi.fn((callback: IdleRequestCallback) => {
      callback({} as IdleDeadline);
      return 1;
    });
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    // Safari has no requestIdleCallback and other browsers can go idle mid-load: neither may start
    // the Replay download while first-load JS is still arriving.
    expect(window.addEventListener).toHaveBeenCalledWith("load", expect.any(Function), { once: true });
    expect(window.requestIdleCallback).not.toHaveBeenCalled();

    fireLoad();

    await vi.waitFor(() => expect(mockAddIntegration).toHaveBeenCalledWith({ name: "Replay" }));
  });

  test("does not download Replay on a page whose URL can hold a credential", async () => {
    const loadChunk = vi.fn(() => ({ replayIntegration: mockReplayIntegration }));
    vi.doMock("@/lib/sentry/replay-integration", loadChunk);
    window.location.href = "https://app.example.com/invite?token=x";
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(loadChunk).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/sentry/replay-integration");
  });

  test("does not add Replay when the page moved to a credential URL during the download", async () => {
    const loadChunk = vi.fn(() => {
      window.location.href = "https://app.example.com/invite?token=x";
      return { replayIntegration: mockReplayIntegration };
    });
    vi.doMock("@/lib/sentry/replay-integration", loadChunk);
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();
    await vi.waitFor(() => expect(loadChunk).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mockAddIntegration).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/sentry/replay-integration");
  });

  test("does not add Replay when Sentry is disabled", async () => {
    window.requestIdleCallback = vi.fn();

    (await importInit())();

    expect(window.requestIdleCallback).not.toHaveBeenCalled();
  });

  test("takes over the page's CSP violations, and sends them without the page's address", async () => {
    window.__formbricksCsp = { queue: [] };
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;
    vi.stubGlobal("location", { pathname: "/c/t0ken", origin: "https://app.example.com" });
    window.location = location as Window["location"] & string;

    (await importInit())();

    expect(window.__formbricksCsp.report).toBeTypeOf("function");
    const { beforeSend }: { beforeSend: (event: unknown, hint: unknown) => unknown } =
      mockInit.mock.calls[0][0];
    const sent = beforeSend(
      { tags: { "csp.route": "/c/*" }, request: { url: "https://app.example.com/c/t0ken" } },
      {}
    );
    expect(JSON.stringify(sent)).not.toContain("t0ken");
  });

  test("drops NEXT_NOT_FOUND errors and keeps everything else", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    const { beforeSend }: { beforeSend: (event: unknown, hint: { originalException?: unknown }) => unknown } =
      mockInit.mock.calls[0][0];
    const event = { message: "boom" };

    const notFound = Object.assign(new Error("not found"), { digest: "NEXT_NOT_FOUND" });
    expect(beforeSend(event, { originalException: notFound })).toBeNull();
    expect(beforeSend(event, { originalException: new Error("boom") })).toEqual(event);
    expect(beforeSend(event, {})).toEqual(event);
  });

  test("drops the Chrome for iOS stack overflow on link surveys (ENG-3679)", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    const { beforeSend }: { beforeSend: (event: unknown, hint: object) => unknown } =
      mockInit.mock.calls[0][0];
    const event = {
      exception: {
        values: [
          {
            type: "RangeError",
            value: "Maximum call stack size exceeded.",
            stacktrace: { frames: [{ filename: "app:///s/abc", function: "Ck" }] },
          },
        ],
      },
      request: {
        url: "https://app.formbricks.com/s/abc",
        headers: { "User-Agent": "Mozilla/5.0 (iPhone) CriOS/158.0.8127 Mobile/15E148" },
      },
    };

    expect(beforeSend(event, {})).toBeNull();
  });

  test("does nothing on the server where there is no window", async () => {
    vi.stubGlobal("window", undefined);

    (await importInit())();

    expect(mockInit).not.toHaveBeenCalled();
  });
});
