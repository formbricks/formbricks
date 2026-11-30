import { describe, expect, test, vi } from "vitest";
import { removeStartAtFromUrl } from "./start-at";

const createWindow = (href: string, replaceState: History["replaceState"]) =>
  ({
    location: { href } as Location,
    history: { replaceState } as History,
  }) satisfies Pick<Window, "location" | "history">;

describe("removeStartAtFromUrl", () => {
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
    const replaceState = vi.fn(() => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(() =>
      removeStartAtFromUrl(createWindow("https://surveys.example.com/s/abc?startAt=gone", replaceState))
    ).not.toThrow();
    expect(replaceState).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
