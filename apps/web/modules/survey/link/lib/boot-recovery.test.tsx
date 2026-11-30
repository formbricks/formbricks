import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BOOT_FAILED_MESSAGE_ID,
  BOOT_GRACE_MS,
  BOOT_WATCHDOG_SOURCE,
  LINK_SURVEY_BOOTED_FLAG,
  bootReloadStorageKey,
  markLinkSurveyBooted,
} from "./boot-recovery";

const PATHNAME = "/s/clsurvey000000000000000";

/** A stand-in for `window`: the watchdog only touches what it is handed, so jsdom's locked `location` stays out of the way. */
const createFakeWindow = (storage: Storage | "throws" = window.sessionStorage) => {
  const target = new EventTarget();
  const fakeWindow = {
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    document,
    location: { pathname: PATHNAME, reload: vi.fn() },
    fetch: vi.fn(() => Promise.resolve(new Response(""))),
    setTimeout: (handler: () => void, ms: number) => setTimeout(handler, ms),
    [LINK_SURVEY_BOOTED_FLAG]: undefined as boolean | undefined,
  } as Record<string, unknown> & {
    dispatchEvent: (event: Event) => boolean;
    location: { pathname: string; reload: ReturnType<typeof vi.fn> };
    fetch: ReturnType<typeof vi.fn>;
  };
  Object.defineProperty(fakeWindow, "sessionStorage", {
    get: () => {
      if (storage === "throws") throw new DOMException("denied", "SecurityError");
      return storage;
    },
  });
  return fakeWindow;
};

type TFakeWindow = ReturnType<typeof createFakeWindow>;

const startWatchdog = (fakeWindow: TFakeWindow) => {
  // Evaluated from the same source string the layout inlines, so the test runs what the browser runs,
  // only handed the fake window instead of the real one. (jsdom here does not execute inline scripts.)
  // oxlint-disable-next-line typescript/no-implied-eval -- evaluating the shipped inline-script source is the point of the test
  const watchdog = new Function(`return (${BOOT_WATCHDOG_SOURCE});`)() as (w: unknown) => void;
  watchdog(fakeWindow);
};

const renderMessage = () => {
  document.body.innerHTML = `<div id="${BOOT_FAILED_MESSAGE_ID}" hidden><p>This survey couldn't load.</p><button type="button">Reload page</button></div>`;
  return document.getElementById(BOOT_FAILED_MESSAGE_ID)!;
};

const crashBeforeBoot = (fakeWindow: TFakeWindow) => fakeWindow.dispatchEvent(new Event("error"));

describe("link survey boot watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  test("reloads once, bypassing the cache for the page's Next.js scripts, when the page has not booted after the grace period", async () => {
    document.body.innerHTML = `<script src="/_next/static/chunks/app.js"></script><script src="/js/other.js"></script>`;
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS - 1);
    expect(fakeWindow.location.reload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fakeWindow.fetch).toHaveBeenCalledTimes(1);
    expect(fakeWindow.fetch).toHaveBeenCalledWith(expect.stringContaining("/_next/static/chunks/app.js"), {
      cache: "reload",
    });
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(bootReloadStorageKey(PATHNAME))).toBe("1");
  });

  test("an unhandled rejection before boot counts as a crash too", async () => {
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    fakeWindow.dispatchEvent(new Event("unhandledrejection"));
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);

    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1);
  });

  test("shows the message instead of reloading again when the reload failed too, so it never loops", async () => {
    const message = renderMessage();
    window.sessionStorage.setItem(bootReloadStorageKey(PATHNAME), "1");
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
    expect(message.hidden).toBe(false);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS * 2);
    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
  });

  test("the message's Reload button reloads the page", async () => {
    const message = renderMessage();
    window.sessionStorage.setItem(bootReloadStorageKey(PATHNAME), "1");
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);
    message.querySelector("button")!.click();

    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1);
  });

  test("does nothing when the survey boots within the grace period", async () => {
    const message = renderMessage();
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS - 1);
    fakeWindow[LINK_SURVEY_BOOTED_FLAG] = true;
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
    expect(message.hidden).toBe(true);
  });

  test("ignores errors after the survey has booted", async () => {
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);
    fakeWindow[LINK_SURVEY_BOOTED_FLAG] = true;

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS * 2);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
  });

  test("never reloads on a slow page that reports no error", async () => {
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
  });

  test("shows the message straight away when sessionStorage is unavailable, since a reload could not be bounded", async () => {
    const message = renderMessage();
    const fakeWindow = createFakeWindow("throws");
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
    expect(message.hidden).toBe(false);
  });

  test("still reloads when refetching a script hangs", async () => {
    document.body.innerHTML = `<script src="/_next/static/chunks/app.js"></script>`;
    const fakeWindow = createFakeWindow();
    fakeWindow.fetch.mockReturnValue(new Promise(() => {}));
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);
    expect(fakeWindow.location.reload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5000);
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1);
  });
});

describe("markLinkSurveyBooted", () => {
  test("marks the page booted and clears the reload flag, so a later failure gets its one reload again", () => {
    window.sessionStorage.setItem(bootReloadStorageKey(window.location.pathname), "1");

    markLinkSurveyBooted(window);

    expect((window as unknown as Record<string, unknown>)[LINK_SURVEY_BOOTED_FLAG]).toBe(true);
    expect(window.sessionStorage.getItem(bootReloadStorageKey(window.location.pathname))).toBeNull();
  });

  test("still marks the page booted when sessionStorage throws", () => {
    const fakeWindow = createFakeWindow("throws");

    markLinkSurveyBooted(fakeWindow as unknown as Window);

    expect(fakeWindow[LINK_SURVEY_BOOTED_FLAG]).toBe(true);
  });
});
