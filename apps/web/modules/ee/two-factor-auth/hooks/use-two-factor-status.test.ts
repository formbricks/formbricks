/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createQueryWrapper } from "@/modules/api/lib/hook-test-utils";
import { updateTwoFactorStatus } from "@/modules/ee/two-factor-auth/lib/query";
import { useTwoFactorStatus } from "./use-two-factor-status";

describe("useTwoFactorStatus", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("starts from the page's status and never fetches it", () => {
    const consoleError = vi.spyOn(console, "error");
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useTwoFactorStatus({ enabled: true, hasPendingSetup: false }), {
      wrapper,
    });

    expect(result.current).toEqual({ enabled: true, hasPendingSetup: false });
    expect(fetch).not.toHaveBeenCalled();
    // TanStack Query reports a query with no `queryFn` as a configuration error on every render.
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  test("follows a write to the cache, and a re-render with the page's old status doesn't undo it", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const { result, rerender } = renderHook(
      () => useTwoFactorStatus({ enabled: false, hasPendingSetup: false }),
      { wrapper }
    );

    act(() => updateTwoFactorStatus(queryClient, { enabled: true }));
    await waitFor(() => expect(result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    rerender();

    expect(result.current).toEqual({ enabled: true, hasPendingSetup: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("takes a new status the page renders with, after a mutation wrote another", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const { result, rerender } = renderHook(
      ({ status }: { status: { enabled: boolean; hasPendingSetup: boolean } }) => useTwoFactorStatus(status),
      { wrapper, initialProps: { status: { enabled: false, hasPendingSetup: false } } }
    );

    act(() => updateTwoFactorStatus(queryClient, { hasPendingSetup: true }));
    await waitFor(() => expect(result.current).toEqual({ enabled: false, hasPendingSetup: true }));

    // Turned on in another tab, then the page refreshed.
    rerender({ status: { enabled: true, hasPendingSetup: false } });

    await waitFor(() => expect(result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    expect(fetch).not.toHaveBeenCalled();
  });
});
