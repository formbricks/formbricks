/**
 * @vitest-environment jsdom
 */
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
const WATCHDOG_WINDOW = "__bootWatchdogWindow";

/** A stand-in for `window`: the watchdog only touches what it is handed, so jsdom's locked `location` stays out of the way. */
const createFakeWindow = (storage: Storage | "throws" = window.sessionStorage, pathname = PATHNAME) => {
  const target = new EventTarget();
  const fakeWindow = {
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    document,
    location: { pathname, reload: vi.fn() },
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
  // Run the source the layout inlines, as an injected script like the browser runs it. Vitest's jsdom runs
  // it on jsdom's own window, so the fake window travels on `document`, the one object both share
  // (see load-surveys-script.test.ts).
  (document as unknown as Record<string, unknown>)[WATCHDOG_WINDOW] = fakeWindow;
  const script = document.createElement("script");
  script.textContent = `(${BOOT_WATCHDOG_SOURCE})(document.${WATCHDOG_WINDOW});`;
  document.head.appendChild(script);
  script.remove();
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
    delete (document as unknown as Record<string, unknown>)[WATCHDOG_WINDOW];
  });

  test("does nothing outside link surveys", async () => {
    const fakeWindow = createFakeWindow(window.sessionStorage, "/workspaces/abc/surveys");
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS * 2);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
  });

  test.each([
    ["an invite", "/i/"],
    ["a preview", "/preview/"],
  ])("guards %s page too, and never writes its token to the browser's storage", async (_page, prefix) => {
    const token = "aB3dE5fG7hJ9kL1mN3pQ5r";
    const fakeWindow = createFakeWindow(window.sessionStorage, `${prefix}${token}`);
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);

    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1);
    const keys = Object.keys(window.sessionStorage);
    expect(keys).toEqual([bootReloadStorageKey(`${prefix}${token}`)]);
    expect(keys.join()).not.toContain(token);
  });

  test("a script that fails to load counts as a crash; an image that fails to load does not", async () => {
    const failedLoad = (tagName: string) => {
      const event = new Event("error");
      Object.defineProperty(event, "target", { value: document.createElement(tagName) });
      return event;
    };
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    fakeWindow.dispatchEvent(failedLoad("img"));
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);
    expect(fakeWindow.location.reload).not.toHaveBeenCalled();

    fakeWindow.dispatchEvent(failedLoad("script"));
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1);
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
    expect(document.activeElement).toBe(message.querySelector("button"));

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

  test("does not reload a page that boots while its scripts re-fetch", async () => {
    document.body.innerHTML = `<script src="/_next/static/chunks/app.js"></script>`;
    const fakeWindow = createFakeWindow();
    let finishRefetch: (response: Response) => void = () => {};
    fakeWindow.fetch.mockReturnValue(new Promise<Response>((resolve) => (finishRefetch = resolve)));
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);
    fakeWindow[LINK_SURVEY_BOOTED_FLAG] = true;
    finishRefetch(new Response(""));
    await vi.advanceTimersByTimeAsync(5000);

    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
  });

  test("shows the message once the document has parsed, when it was not there yet after the grace period", async () => {
    window.sessionStorage.setItem(bootReloadStorageKey(PATHNAME), "1");
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const fakeWindow = createFakeWindow();
    startWatchdog(fakeWindow);

    crashBeforeBoot(fakeWindow);
    await vi.advanceTimersByTimeAsync(BOOT_GRACE_MS);
    const message = renderMessage();
    expect(message.hidden).toBe(true);

    readyState.mockRestore();
    document.dispatchEvent(new Event("DOMContentLoaded"));

    expect(message.hidden).toBe(false);
    expect(fakeWindow.location.reload).not.toHaveBeenCalled();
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

  test.each(["/i/", "/preview/"])("on an %s page clears the token-free reload flag", (prefix) => {
    window.sessionStorage.clear();
    const fakeWindow = createFakeWindow(window.sessionStorage, `${prefix}aB3dE5fG7hJ9kL1mN3pQ5r`);
    window.sessionStorage.setItem(bootReloadStorageKey(`${prefix}another0token000000000`), "1");

    markLinkSurveyBooted(fakeWindow as unknown as Window);

    expect(window.sessionStorage).toHaveLength(0);
  });

  test("still marks the page booted when sessionStorage throws", () => {
    const fakeWindow = createFakeWindow("throws");

    markLinkSurveyBooted(fakeWindow as unknown as Window);

    expect(fakeWindow[LINK_SURVEY_BOOTED_FLAG]).toBe(true);
  });
});
