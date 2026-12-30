import { afterEach, describe, expect, test, vi } from "vitest";
import { removeParamsFromUrl, removeStartAtFromUrl } from "./start-at";

const createWindow = (href: string, replaceState: History["replaceState"]) =>
  ({
    location: { href } as Location,
    history: { replaceState } as History,
  }) satisfies Pick<Window, "location" | "history">;

const refuseWith = (error: unknown) =>
  vi.fn(() => {
    throw error;
  });

describe("removeStartAtFromUrl", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("replaces the URL with one that no longer carries startAt and keeps the other params", () => {
    const replaceState = vi.fn();

    removeStartAtFromUrl(
      createWindow("https://surveys.example.com/s/abc?startAt=gone&lang=de", replaceState)
    );

    expect(replaceState).toHaveBeenCalledWith({}, "", "https://surveys.example.com/s/abc?lang=de");
  });

  // ENG-6967: Firefox can refuse a history write with `SecurityError: The operation is insecure.` This
  // runs while the link survey renders, so a throw here would take the survey down with it.
  test("does not throw when the browser refuses the history write", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const replaceState = refuseWith(new DOMException("The operation is insecure.", "SecurityError"));

    expect(() =>
      removeStartAtFromUrl(createWindow("https://surveys.example.com/s/abc?startAt=gone", replaceState))
    ).not.toThrow();
    expect(replaceState).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
  });

  test("lets an error other than the browser's refusal through", () => {
    const replaceState = refuseWith(new TypeError("unexpected"));

    expect(() =>
      removeStartAtFromUrl(createWindow("https://surveys.example.com/s/abc?startAt=gone", replaceState))
    ).toThrow(TypeError);
  });
});

describe("removeParamsFromUrl", () => {
  test("removes every named parameter, and writes nothing when the URL has none of them", () => {
    const replaceState = vi.fn();
    const win = createWindow(
      "https://surveys.example.com/s/abc?q1=4&skipPrefilled=true&plan=pro",
      replaceState
    );

    removeParamsFromUrl(win, ["startAt"]);
    expect(replaceState).not.toHaveBeenCalled();

    removeParamsFromUrl(win, ["q1", "skipPrefilled", "startAt"]);
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(
      {},
      "",
      "https://surveys.example.com/s/abc?plan=pro"
    );
  });
});
