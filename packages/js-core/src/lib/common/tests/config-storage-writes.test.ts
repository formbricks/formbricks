import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { JS_LOCAL_STORAGE_KEY } from "@/lib/common/constants";
import type { TConfig, TUserState, TWorkspaceState } from "@/types/config";
import { mockConfig } from "./__mocks__/config.mock";

/**
 * How often the SDK reads and writes its stored config on a page load and while the page idles
 * (ENG-3777). The config is large (survey definitions, filtered surveys, displays), and every parse and
 * write runs on the main thread of the customer's site. Real `Config`, `setup` and expiry tick; only the
 * network and the DOM-facing modules are stubbed.
 */

const network = vi.hoisted(() => ({
  fetchWorkspaceState: vi.fn(),
  sendUpdatesToBackend: vi.fn(),
}));

vi.mock("@/lib/workspace/state", () => ({
  fetchWorkspaceState: network.fetchWorkspaceState,
  addWorkspaceStateExpiryCheckListener: vi.fn(),
  clearWorkspaceStateExpiryCheckListener: vi.fn(),
}));
vi.mock("@/lib/user/update", () => ({ sendUpdatesToBackend: network.sendUpdatesToBackend }));
vi.mock("@/lib/survey/no-code-action", () => ({
  addPageUrlEventListeners: vi.fn(),
  removePageUrlEventListeners: vi.fn(),
  addClickEventListener: vi.fn(),
  removeClickEventListener: vi.fn(),
  addExitIntentListener: vi.fn(),
  removeExitIntentListener: vi.fn(),
  addScrollDepthListener: vi.fn(),
  removeScrollDepthListener: vi.fn(),
  clearTimeOnPageTimers: vi.fn(),
  resetPageUrlCheck: vi.fn(),
}));
vi.mock("@/lib/creatives/creatives", () => ({ removeCreatives: vi.fn(), showCachedCreatives: vi.fn() }));
vi.mock("@/lib/survey/widget", () => ({ addLiveRegionContainer: vi.fn(), closeSurvey: vi.fn() }));
vi.mock("@/lib/survey/prefetch", () => ({
  prefetchSurveysScriptIfEligible: vi.fn(),
  setSurveysScriptPrefetchAllowed: vi.fn(),
}));
vi.mock("@/lib/visit/visit-tracking", () => ({ startVisitTracking: vi.fn() }));
vi.mock("@/lib/common/debug", () => ({ startDebugSession: vi.fn() }));

const workspaceId = mockConfig.workspaceId;
const appUrl = mockConfig.appUrl;

let stored: Map<string, string>;
let listeners: Map<string, (() => void)[]>;

const storage = {
  getItem: vi.fn((key: string) => stored.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => {
    stored.set(key, value);
  }),
  removeItem: vi.fn((key: string) => {
    stored.delete(key);
  }),
};

const configReads = (): number =>
  storage.getItem.mock.calls.filter(([key]) => key === JS_LOCAL_STORAGE_KEY).length;
const configWrites = (): number =>
  storage.setItem.mock.calls.filter(([key]) => key === JS_LOCAL_STORAGE_KEY).length;

const fire = (type: string): void => {
  for (const listener of listeners.get(type) ?? []) listener();
};

/** A fresh page: new module instances (so a new `Config` singleton and `isSetup`), then `setup()`. */
const loadPage = async (): Promise<{ readConfig: () => TConfig }> => {
  // The previous page is gone: its timers and listeners with it. Clearing timers also resets the fake
  // clock, so keep its time.
  const now = Date.now();
  vi.clearAllTimers();
  vi.setSystemTime(now);
  listeners.clear();
  vi.resetModules();
  const { setup } = await import("@/lib/common/setup");
  const { Config } = await import("@/lib/common/config");
  const result = await setup({ workspaceId, appUrl, userId: "user_abc", attributes: {} });
  expect(result.ok).toBe(true);
  return { readConfig: () => Config.getInstance().get() };
};

describe("stored config reads and writes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));

    stored = new Map();
    listeners = new Map();
    vi.stubGlobal("localStorage", storage);
    // Not in debug mode, which refetches on every load.
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    vi.stubGlobal("window", {
      localStorage: storage,
      location: { search: "", protocol: "https:", host: "example.com", pathname: "/" },
      addEventListener: vi.fn((type: string, listener: () => void) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      }),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      setInterval: (handler: () => void, ms: number) => setInterval(handler, ms),
      clearInterval: (id: number) => {
        clearInterval(id);
      },
    });

    const workspace: TWorkspaceState = {
      ...mockConfig.workspace,
      expiresAt: new Date(Date.now() + 1000 * 60 * 60),
    };
    const user: TUserState = { ...mockConfig.user, expiresAt: new Date(Date.now() + 1000 * 60 * 30) };
    network.fetchWorkspaceState.mockResolvedValue({ ok: true, data: workspace });
    network.sendUpdatesToBackend.mockResolvedValue({ ok: true, data: { state: user } });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("a warm page load reads the config once, and writes nothing while idle until pagehide", async () => {
    // First visit: nothing stored, so setup fetches and writes the config once.
    await loadPage();
    const firstVisitConfig = stored.get(JS_LOCAL_STORAGE_KEY);
    expect(firstVisitConfig).toBeDefined();

    storage.getItem.mockClear();
    storage.setItem.mockClear();
    network.fetchWorkspaceState.mockClear();
    network.sendUpdatesToBackend.mockClear();

    // Next page: nothing expired, nothing changed.
    const page = await loadPage();
    // The stored config loads as before, without a sync.
    expect(page.readConfig()).toEqual(JSON.parse(firstVisitConfig ?? "null"));
    expect(network.fetchWorkspaceState).not.toHaveBeenCalled();
    expect(network.sendUpdatesToBackend).not.toHaveBeenCalled();
    expect(configReads()).toBe(1);
    expect(configWrites()).toBe(0);

    const expiresAtBefore = new Date(page.readConfig().user.expiresAt ?? 0).getTime();

    // Five minutes idle: the 60 s tick still pushes the user state's expiry ahead, in memory only.
    vi.advanceTimersByTime(5 * 60_000);
    expect(new Date(page.readConfig().user.expiresAt ?? 0).getTime()).toBeGreaterThan(expiresAtBefore);
    expect(configWrites()).toBe(0);

    // Leaving the page writes the moved expiry once; nothing has changed since, so the next is a no-op.
    fire("pagehide");
    expect(configWrites()).toBe(1);
    expect(JSON.parse(stored.get(JS_LOCAL_STORAGE_KEY) ?? "null")).toEqual(
      JSON.parse(JSON.stringify(page.readConfig()))
    );
    fire("pagehide");
    expect(configWrites()).toBe(1);

    // The storage key and the stored shape are unchanged.
    expect([...stored.keys()]).toEqual([JS_LOCAL_STORAGE_KEY]);
    expect(Object.keys(JSON.parse(stored.get(JS_LOCAL_STORAGE_KEY) ?? "{}") as object).sort()).toEqual(
      Object.keys(JSON.parse(firstVisitConfig ?? "{}") as object).sort()
    );
  });

  test("pagehide writes nothing when the config has not changed since it was loaded", async () => {
    await loadPage();
    storage.setItem.mockClear();

    await loadPage();
    fire("pagehide");

    expect(configWrites()).toBe(0);
  });
});
