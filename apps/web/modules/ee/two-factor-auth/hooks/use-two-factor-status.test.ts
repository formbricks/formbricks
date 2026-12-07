/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createQueryWrapper } from "@/modules/api/lib/hook-test-utils";
import { twoFactorKeys, updateTwoFactorStatus } from "@/modules/ee/two-factor-auth/lib/query";
import { useTwoFactorStatus } from "./use-two-factor-status";

type TStatus = { enabled: boolean; hasPendingSetup: boolean };

describe("useTwoFactorStatus", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("starts from the page's status and never fetches it", () => {
    const consoleError = vi.spyOn(console, "error");
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(() => useTwoFactorStatus({ enabled: true, hasPendingSetup: false }, 1), {
      wrapper,
    });

    expect(result.current).toEqual({ enabled: true, hasPendingSetup: false });
    expect(fetch).not.toHaveBeenCalled();
    // TanStack Query reports a query with no `queryFn` as a configuration error on every render.
    expect(consoleError).not.toHaveBeenCalled();
  });

  test("follows a write to the cache, and a re-render with the page's old status doesn't undo it", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const { result, rerender } = renderHook(
      () => useTwoFactorStatus({ enabled: false, hasPendingSetup: false }, 1),
      { wrapper }
    );

    act(() => updateTwoFactorStatus(queryClient, { enabled: true }, 1));
    await waitFor(() => expect(result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    rerender();

    expect(result.current).toEqual({ enabled: true, hasPendingSetup: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("takes a new status the page renders with, after a mutation wrote another", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const { result, rerender } = renderHook(
      ({ status, readAt }: { status: TStatus; readAt: number }) => useTwoFactorStatus(status, readAt),
      { wrapper, initialProps: { status: { enabled: false, hasPendingSetup: false }, readAt: 1 } }
    );

    act(() => updateTwoFactorStatus(queryClient, { hasPendingSetup: true }, 1));
    await waitFor(() => expect(result.current).toEqual({ enabled: false, hasPendingSetup: true }));

    // Turned on in another tab, then the page refreshed.
    rerender({ status: { enabled: true, hasPendingSetup: false }, readAt: 2 });

    await waitFor(() => expect(result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    expect(fetch).not.toHaveBeenCalled();
  });

  test("takes a fresh read equal to the page's first status, which a value comparison would drop", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const { result, rerender } = renderHook(
      ({ status, readAt }: { status: TStatus; readAt: number }) => useTwoFactorStatus(status, readAt),
      { wrapper, initialProps: { status: { enabled: false, hasPendingSetup: false }, readAt: 1 } }
    );

    // Turned on here.
    act(() => updateTwoFactorStatus(queryClient, { enabled: true, hasPendingSetup: false }, 1));
    await waitFor(() => expect(result.current).toEqual({ enabled: true, hasPendingSetup: false }));

    // Turned off in another tab, then the page refreshed: the same status it first rendered with.
    rerender({ status: { enabled: false, hasPendingSetup: false }, readAt: 2 });

    await waitFor(() => expect(result.current).toEqual({ enabled: false, hasPendingSetup: false }));
  });

  test("a remount with a newer read replaces the status a mutation cached before it", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const first = renderHook(() => useTwoFactorStatus({ enabled: false, hasPendingSetup: false }, 1), {
      wrapper,
    });

    // Turned on here, then the user navigates away: the cache outlives the page.
    act(() => updateTwoFactorStatus(queryClient, { enabled: true, hasPendingSetup: false }, 1));
    await waitFor(() => expect(first.result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    first.unmount();

    // Turned off in another tab; coming back renders the page again from a new server read.
    const { result } = renderHook(() => useTwoFactorStatus({ enabled: false, hasPendingSetup: false }, 2), {
      wrapper,
    });

    expect(result.current).toEqual({ enabled: false, hasPendingSetup: false });
    await waitFor(() =>
      expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
        enabled: false,
        hasPendingSetup: false,
        readAt: 2,
      })
    );
  });

  test("a remount with the same read keeps the status a mutation wrote since", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const first = renderHook(() => useTwoFactorStatus({ enabled: false, hasPendingSetup: false }, 1), {
      wrapper,
    });

    act(() => updateTwoFactorStatus(queryClient, { enabled: true }, 1));
    await waitFor(() => expect(first.result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    first.unmount();

    // A client-side remount of the same server render: its read is no fresher than the mutation.
    const { result } = renderHook(() => useTwoFactorStatus({ enabled: false, hasPendingSetup: false }, 1), {
      wrapper,
    });

    expect(result.current).toEqual({ enabled: true, hasPendingSetup: false });
  });

  test("a re-render with the same read but new props objects keeps the mutation's status", async () => {
    const { queryClient, wrapper } = createQueryWrapper();
    const { result, rerender } = renderHook(
      ({ status, readAt }: { status: TStatus; readAt: number }) => useTwoFactorStatus(status, readAt),
      { wrapper, initialProps: { status: { enabled: false, hasPendingSetup: false }, readAt: 1 } }
    );

    act(() => updateTwoFactorStatus(queryClient, { enabled: true }, 1));
    await waitFor(() => expect(result.current).toEqual({ enabled: true, hasPendingSetup: false }));
    rerender({ status: { enabled: false, hasPendingSetup: false }, readAt: 1 });

    expect(result.current).toEqual({ enabled: true, hasPendingSetup: false });
  });
});
