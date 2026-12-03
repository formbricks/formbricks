import { afterEach, describe, expect, test, vi } from "vitest";
import { addPageListeners, removePageListeners } from "@/lib/page-listeners";

/*
 * The two listeners the old JS Core broke (spec section 1): its `beforeunload` cleanup was removed with a
 * new function, so it never came off, and its exit-intent listener was added on `body` but removed from
 * `document`. Each test here fails on that old behaviour.
 */

afterEach(() => {
  removePageListeners();
  vi.restoreAllMocks();
});

const handlers = () => ({ onPageChange: vi.fn(), onNoCodeEvent: vi.fn() });

describe("the beforeunload cleanup", () => {
  test("is removed with the same function it was added with", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    addPageListeners(handlers());
    const added = add.mock.calls.filter(([type]) => type === "beforeunload").map(([, listener]) => listener);
    removePageListeners();

    expect(added).toHaveLength(1);
    expect(remove).toHaveBeenCalledWith("beforeunload", added[0]);
  });

  test("runs once on unload: it takes the page listeners off, then itself", () => {
    const page = handlers();
    addPageListeners(page);
    const remove = vi.spyOn(window, "removeEventListener");

    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new Event("popstate"));

    expect(remove.mock.calls.filter(([type]) => type === "beforeunload")).toHaveLength(1);
    expect(page.onPageChange).not.toHaveBeenCalled();
  });

  test("is added once however often setup runs", () => {
    const add = vi.spyOn(window, "addEventListener");

    addPageListeners(handlers());
    addPageListeners(handlers());

    expect(add.mock.calls.filter(([type]) => type === "beforeunload")).toHaveLength(1);
  });
});

describe("the exit-intent listener", () => {
  test("is removed from the element it was added on", () => {
    const add = vi.spyOn(document.body, "addEventListener");
    const remove = vi.spyOn(document.body, "removeEventListener");

    addPageListeners(handlers());
    const added = add.mock.calls.filter(([type]) => type === "mouseleave").map(([, listener]) => listener);
    removePageListeners();

    expect(added).toHaveLength(1);
    expect(remove).toHaveBeenCalledWith("mouseleave", added[0]);
  });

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
