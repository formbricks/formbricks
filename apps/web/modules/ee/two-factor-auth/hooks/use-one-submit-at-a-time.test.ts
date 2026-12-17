/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { useOneSubmitAtATime } from "./use-one-submit-at-a-time";

describe("useOneSubmitAtATime", () => {
  test("ignores a second submit while the first is in flight, and takes one again once it settles", () => {
    const { result } = renderHook(() => useOneSubmitAtATime());
    let settleFirst = () => {};
    const first = vi.fn((settled: () => void) => {
      settleFirst = settled;
    });
    const second = vi.fn();
    const third = vi.fn();

    result.current(first);
    result.current(second);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();

    settleFirst();
    result.current(third);
    expect(third).toHaveBeenCalledOnce();
  });

  test("keeps the guard across renders", () => {
    const { result, rerender } = renderHook(() => useOneSubmitAtATime());
    const first = vi.fn();
    const second = vi.fn();

    result.current(first);
    rerender();
    result.current(second);

    expect(second).not.toHaveBeenCalled();
  });
});
