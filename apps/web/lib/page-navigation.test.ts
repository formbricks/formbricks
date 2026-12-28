import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const setup = async (basePath = "") => {
  vi.doMock("@/lib/env-client", () => ({ NEXT_BASE_PATH: basePath }));
  const location = { assign: vi.fn(), reload: vi.fn() };
  const page = Object.assign(new EventTarget(), { location });
  vi.stubGlobal("window", page);
  const show = (persisted: boolean) =>
    page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  return { ...(await import("./page-navigation")), location, show };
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
  });

  test("reloads the page it left when the browser restores it from memory", async () => {
    const { openAsNewPage, location, show } = await setup();
    openAsNewPage("/workspaces/w1");
    // The first show of a page that was still loading when it was left.
    show(false);
    expect(location.reload).not.toHaveBeenCalled();
    show(true);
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

test("work holds the page until it settles, also when it fails", async () => {
  const { holdPageWhile, isPageHeld } = await setup();
  const { promise, resolve } = Promise.withResolvers<string>();
  const work = holdPageWhile(() => promise);
  expect(isPageHeld()).toBe(true);
  resolve("done");
  await expect(work).resolves.toBe("done");
  expect(isPageHeld()).toBe(false);

  await expect(holdPageWhile(() => Promise.reject(new Error("failed")))).rejects.toThrow("failed");
  expect(isPageHeld()).toBe(false);
});
