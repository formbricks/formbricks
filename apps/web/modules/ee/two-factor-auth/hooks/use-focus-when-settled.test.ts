/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { useFocusWhenSettled } from "./use-focus-when-settled";

describe("useFocusWhenSettled", () => {
  test("focuses the field only once the request is no longer pending, and only once", () => {
    const setFocus = vi.fn();
    const { result, rerender } = renderHook(({ isPending }) => useFocusWhenSettled(isPending, setFocus), {
      initialProps: { isPending: true },
    });

    result.current("code");
    rerender({ isPending: true });
    expect(setFocus).not.toHaveBeenCalled();

    rerender({ isPending: false });
    expect(setFocus).toHaveBeenCalledExactlyOnceWith("code");

    rerender({ isPending: false });
    expect(setFocus).toHaveBeenCalledOnce();
  });

  test("does nothing when no field was asked for", () => {
    const setFocus = vi.fn();
    const { rerender } = renderHook(({ isPending }) => useFocusWhenSettled(isPending, setFocus), {
      initialProps: { isPending: true },
    });
    rerender({ isPending: false });
    expect(setFocus).not.toHaveBeenCalled();
  });
});
