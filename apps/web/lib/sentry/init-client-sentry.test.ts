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

  test("preserves tracing, replay sampling and privacy options", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    expect(mockInit).toHaveBeenCalledWith(
      expect.objectContaining({
        tracesSampleRate: 0,
        replaysOnErrorSampleRate: 1.0,
        replaysSessionSampleRate: 0.1,
        debug: false,
        sendDefaultPii: false,
        sendClientReports: false,
      })
    );
    expect(mockReplayIntegration).toHaveBeenCalledWith(
      expect.objectContaining({ maskAllText: true, blockAllMedia: true })
    );
    expect(mockAddIntegration).toHaveBeenCalledWith({ name: "Replay" });
  });

  test("does not add Replay on a page whose URL can hold a credential", async () => {
    window.location.href = "https://app.example.com/invite?token=x";
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockReplayIntegration).not.toHaveBeenCalled();
  });

  test("drops NEXT_NOT_FOUND errors and keeps everything else", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    const { beforeSend } = mockInit.mock.calls[0][0];
    const event = { message: "boom" };

    const notFound = Object.assign(new Error("not found"), { digest: "NEXT_NOT_FOUND" });
    expect(beforeSend(event, { originalException: notFound })).toBeNull();
    expect(beforeSend(event, { originalException: new Error("boom") })).toEqual(event);
    expect(beforeSend(event, {})).toEqual(event);
  });

  test("drops stale server action errors, which the reload prompt already handles", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    const { beforeSend } = mockInit.mock.calls[0][0];
    const event = { message: "boom" };
    const staleAction = Object.assign(
      new Error(
        'Server Action "7f8e93d" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action'
      ),
      {
        name: "UnrecognizedActionError",
      }
    );

    expect(beforeSend(event, { originalException: staleAction })).toBeNull();

    // An application error that only borrows the name is still reported: dropping it would hide a
    // real error behind a reload prompt that has no business being up.
    const impostor = Object.assign(new Error("boom"), { name: "UnrecognizedActionError" });
    expect(beforeSend(event, { originalException: impostor })).toEqual(event);
  });

  test("keeps reporting server actions that got an unexpected response", async () => {
    window[SENTRY_CLIENT_RUNTIME_CONFIG_KEY] = CONFIG;

    (await importInit())();

    const { beforeSend } = mockInit.mock.calls[0][0];
    const event = { message: "boom" };
    const unexpectedResponse = Object.assign(
      new Error("An unexpected response was received from the server."),
      { __NEXT_ERROR_CODE: "E394" }
    );

    // Unlike a stale action, this is a real failure in front of the app (ENG-2899). The notice tells
    // the user, but Sentry is the only signal we get that it is happening, so it must not be filtered
    // out as framework noise.
    expect(beforeSend(event, { originalException: unexpectedResponse })).toEqual(event);
  });

  test("does nothing on the server where there is no window", async () => {
    vi.stubGlobal("window", undefined);

    (await importInit())();

    expect(mockInit).not.toHaveBeenCalled();
  });
});
