import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const setup = async (basePath = "") => {
  vi.doMock("@/lib/env-client", () => ({ NEXT_BASE_PATH: basePath }));
  const listeners: ((event: { persisted: boolean }) => void)[] = [];
  const location = { assign: vi.fn(), replace: vi.fn(), reload: vi.fn() };
  vi.stubGlobal("window", {
    location,
    addEventListener: (_: string, listener: (typeof listeners)[number]) => listeners.push(listener),
  });
  return { ...(await import("./page-navigation")), location, listeners };
};

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock("@/lib/env-client");
  vi.unstubAllGlobals();
});

describe("openAsNewPage", () => {
  test("loads the path under the base path, which only the router adds by itself", async () => {
    const { openAsNewPage, location } = await setup("/fb");
    openAsNewPage("/workspaces/w1");
    expect(location.assign).toHaveBeenCalledExactlyOnceWith("/fb/workspaces/w1");
    expect(location.replace).not.toHaveBeenCalled();
  });

  test("can take the current page's place in the history", async () => {
    const { openAsNewPage, location } = await setup();
    openAsNewPage("/workspaces/w1", { replace: true });
    expect(location.replace).toHaveBeenCalledExactlyOnceWith("/workspaces/w1");
    expect(location.assign).not.toHaveBeenCalled();
  });

  test("reloads the page it left when the browser restores it from memory", async () => {
    const { openAsNewPage, location, listeners } = await setup();
    openAsNewPage("/workspaces/w1");
    listeners.forEach((listener) => listener({ persisted: false }));
    expect(location.reload).not.toHaveBeenCalled();
    listeners.forEach((listener) => listener({ persisted: true }));
    expect(location.reload).toHaveBeenCalledOnce();
  });
});

test("the page is held until every piece of work let go, each counted once", async () => {
  const { holdPage, isPageHeld } = await setup();
  expect(isPageHeld()).toBe(false);
  const releaseFirst = holdPage();
  const releaseSecond = holdPage();
  releaseFirst();
  releaseFirst();
  expect(isPageHeld()).toBe(true);
  releaseSecond();
  expect(isPageHeld()).toBe(false);
});
