import { afterEach, describe, expect, test, vi } from "vitest";
import { addPageListeners, removePageListeners } from "@/lib/page-listeners";

/*
 * The page listeners stay for the life of the document. The old JS Core took them off on `beforeunload`,
 * which also fires for a navigation the visitor then cancels and before a page goes into the back/forward
 * cache; either way the page stayed with no listeners. Its exit-intent listener was also added on `body`
 * but removed from `document`. The tests on those two fail on that old behaviour.
 */

afterEach(() => {
  removePageListeners();
  vi.restoreAllMocks();
});

const handlers = () => ({
  onPageChange: vi.fn<Parameters<typeof addPageListeners>[0]["onPageChange"]>(),
  onNoCodeEvent: vi.fn<Parameters<typeof addPageListeners>[0]["onNoCodeEvent"]>(),
});

describe("the page listeners", () => {
  test("stay on after a beforeunload, as the page may stay (a cancelled navigation, the back/forward cache)", () => {
    const page = handlers();
    addPageListeners(page);

    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new Event("popstate"));
    document.body.dispatchEvent(new MouseEvent("mouseleave", { clientY: 0 }));

    expect(page.onPageChange).toHaveBeenCalledTimes(1);
    expect(page.onNoCodeEvent.mock.calls).toEqual([[{ kind: "exitIntent" }]]);
  });

  test("a setup that runs again adds no second set of listeners", () => {
    const first = handlers();
    const second = handlers();
    addPageListeners(first);
    addPageListeners(second);

    window.dispatchEvent(new Event("popstate"));

    expect(first.onPageChange.mock.calls.length + second.onPageChange.mock.calls.length).toBe(1);
  });
});

describe("the exit-intent listener", () => {
  test("reports a pointer leaving through the top edge, and stops once removed", () => {
    const page = handlers();
    addPageListeners(page);

    document.body.dispatchEvent(new MouseEvent("mouseleave", { clientY: 0 }));
    removePageListeners();
    document.body.dispatchEvent(new MouseEvent("mouseleave", { clientY: 0 }));

    expect(page.onNoCodeEvent.mock.calls).toEqual([[{ kind: "exitIntent" }]]);
  });

  test("only a pointer leaving through the top edge counts", () => {
    const page = handlers();
    addPageListeners(page);

    document.body.dispatchEvent(new MouseEvent("mouseleave", { clientY: 40 }));

    expect(page.onNoCodeEvent).not.toHaveBeenCalled();
  });
});
