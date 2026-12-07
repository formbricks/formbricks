/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { useFocusWhenSettled } from "./use-focus-when-settled";

describe("useFocusWhenSettled", () => {
  test("focuses the field only once the request is no longer pending, and only once", () => {
    const setFocus = vi.fn();
    const { result, rerender } = renderHook(({ isPending }) => useFocusWhenSettled(isPending, setFocus), {
      initialProps: { isPending: true },
    });

    act(() => result.current("code"));
    rerender({ isPending: true });
    expect(setFocus).not.toHaveBeenCalled();

    rerender({ isPending: false });
    expect(setFocus).toHaveBeenCalledExactlyOnceWith("code");

    rerender({ isPending: false });
    expect(setFocus).toHaveBeenCalledOnce();
  });

  test("focuses a field queued while isPending never committed as true (a refusal faster than the render)", () => {
    const setFocus = vi.fn();
    const { result } = renderHook(() => useFocusWhenSettled(false, setFocus));

    act(() => result.current("password"));
    expect(setFocus).toHaveBeenCalledExactlyOnceWith("password");
  });

  test("focuses the same field again when it is queued again", () => {
    const setFocus = vi.fn();
    const { result } = renderHook(() => useFocusWhenSettled(false, setFocus));

    act(() => result.current("code"));
    act(() => result.current("code"));
    expect(setFocus).toHaveBeenCalledTimes(2);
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
