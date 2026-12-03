/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createQueryWrapper, jsonResponse as json } from "@/modules/api/lib/hook-test-utils";
import { type TTwoFactorStatus, twoFactorKeys } from "@/modules/ee/two-factor-auth/lib/query";
import {
  useConfirmTwoFactorEnrollment,
  useIsTwoFactorChangePending,
  useRemoveTwoFactor,
  useStartTwoFactorEnrollment,
} from "./use-two-factor-mutations";
import { useTwoFactorStatus } from "./use-two-factor-status";

describe("2FA mutations", () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("each mutation posts to its own route", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json({ data: { totpUri: "u", qrCodeDataUrl: "q", secret: "s" } }, 201))
      .mockResolvedValueOnce(json({ data: { backupCodes: ["c"] } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(
      () => ({
        start: useStartTwoFactorEnrollment(),
        confirm: useConfirmTwoFactorEnrollment(),
        remove: useRemoveTwoFactor(),
      }),
      { wrapper }
    );

    await act(() => result.current.start.mutateAsync({ password: "pw" }));
    await act(() => result.current.confirm.mutateAsync({ code: "123456" }));
    await act(() => result.current.remove.mutateAsync({ password: "pw", code: "123456" }));

    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      "/api/internal/users/me/two-factor/enrollment",
      "/api/internal/users/me/two-factor/enrollment/confirmation",
      "/api/internal/users/me/two-factor/removal",
    ]);
  });

  test("a change counts as pending until its answer arrives", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(fetch).mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)));
    const { wrapper } = createQueryWrapper();

    const { result } = renderHook(
      () => ({ confirm: useConfirmTwoFactorEnrollment(), isPending: useIsTwoFactorChangePending() }),
      { wrapper }
    );
    expect(result.current.isPending).toBe(false);

    act(() => result.current.confirm.mutate({ code: "123456" }));
    await waitFor(() => expect(result.current.isPending).toBe(true));

    answer(json({ data: { backupCodes: ["c"] } }));
    await waitFor(() => expect(result.current.isPending).toBe(false));
  });

  describe("the 2FA status", () => {
    const SEEDED_AT = Date.parse("2026-12-01T11:00:00.000Z");
    const seededWrapper = (status: TTwoFactorStatus) => {
      const query = createQueryWrapper();
      query.queryClient.setQueryData(twoFactorKeys.status(), { ...status, readAt: SEEDED_AT });
      return query;
    };
    const statusOf = (queryClient: ReturnType<typeof createQueryWrapper>["queryClient"]) => {
      const { enabled, hasPendingSetup } = queryClient.getQueryData<TTwoFactorStatus>(
        twoFactorKeys.status()
      )!;
      return { enabled, hasPendingSetup };
    };

    test("a started setup is pending", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        json({ data: { totpUri: "u", qrCodeDataUrl: "q", secret: "s" } }, 201)
      );
      const { queryClient, wrapper } = seededWrapper({ enabled: false, hasPendingSetup: false });
      const { result } = renderHook(() => useStartTwoFactorEnrollment(), { wrapper });

      await act(() => result.current.mutateAsync({ password: "pw" }));

      expect(statusOf(queryClient)).toEqual({
        enabled: false,
        hasPendingSetup: true,
      });
    });

    test("a confirmation turns 2FA on and leaves no setup pending", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(json({ data: { backupCodes: ["c"] } }));
      const { queryClient, wrapper } = seededWrapper({ enabled: false, hasPendingSetup: true });
      const { result } = renderHook(() => useConfirmTwoFactorEnrollment(), { wrapper });

      await act(() => result.current.mutateAsync({ code: "123456" }));

      expect(statusOf(queryClient)).toEqual({
        enabled: true,
        hasPendingSetup: false,
      });
    });

    test("a removal turns 2FA off", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
      const { queryClient, wrapper } = seededWrapper({ enabled: true, hasPendingSetup: false });
      const { result } = renderHook(() => useRemoveTwoFactor(), { wrapper });

      await act(() => result.current.mutateAsync({ password: "pw", code: "123456" }));

      expect(statusOf(queryClient)).toEqual({
        enabled: false,
        hasPendingSetup: false,
      });
    });

    test("a refusal that proves the setting's state sets it", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        json({ title: "Conflict", status: 409, detail: "", code: "two_factor_not_enabled" }, 409)
      );
      const { queryClient, wrapper } = seededWrapper({ enabled: true, hasPendingSetup: true });
      const { result } = renderHook(() => useRemoveTwoFactor(), { wrapper });

      await act(() => result.current.mutateAsync({ password: "pw", code: "123456" }).catch(() => undefined));

      expect(statusOf(queryClient)).toEqual({
        enabled: false,
        hasPendingSetup: true,
      });
    });

    // The server's Date header, written once the change committed, orders it against the page's reads.
    test("stamps the status with when the server answered, so a page read from before the change can't undo it", async () => {
      const answered = "Tue, 01 Dec 2026 12:00:05 GMT";
      const answeredMs = Date.parse(answered);
      const response = json({ data: { backupCodes: ["c"] } });
      response.headers.set("Date", answered);
      vi.mocked(fetch).mockResolvedValueOnce(response);
      const { wrapper } = createQueryWrapper();
      const off = { enabled: false, hasPendingSetup: true };

      const { result, rerender } = renderHook(
        ({ readAt }) => ({
          status: useTwoFactorStatus(off, readAt),
          confirm: useConfirmTwoFactorEnrollment(),
        }),
        { wrapper, initialProps: { readAt: SEEDED_AT } }
      );
      await act(() => result.current.confirm.mutateAsync({ code: "123456" }));
      await waitFor(() => expect(result.current.status.enabled).toBe(true));

      // A render read just before the change, delivered after it: newer than the seed, older than the answer.
      rerender({ readAt: answeredMs - 1 });
      expect(result.current.status.enabled).toBe(true);
      // Within the answer's second, the read may come from before the change too.
      rerender({ readAt: answeredMs + 999 });
      expect(result.current.status.enabled).toBe(true);
      // A read from after that second is fresh, and wins.
      rerender({ readAt: answeredMs + 1_000 });
      expect(result.current.status.enabled).toBe(false);
    });

    // Without a readable Date the answer's time is unknown: the change applies, and the read time isn't guessed
    // from the browser's clock.
    test("an answer without a Date header applies the change and keeps the read time", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(json({ data: { backupCodes: ["c"] } }));
      const { queryClient, wrapper } = seededWrapper({ enabled: false, hasPendingSetup: true });
      const { result } = renderHook(() => useConfirmTwoFactorEnrollment(), { wrapper });

      await act(() => result.current.mutateAsync({ code: "123456" }));

      expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
        enabled: true,
        hasPendingSetup: false,
        readAt: SEEDED_AT,
      });
    });

    test("an answer older than the status read since leaves it as it was", async () => {
      const answered = "Tue, 01 Dec 2026 12:00:05 GMT";
      const response = json({ data: { backupCodes: ["c"] } });
      response.headers.set("Date", answered);
      vi.mocked(fetch).mockResolvedValueOnce(response);
      const { queryClient, wrapper } = createQueryWrapper();
      // A page read after the answer's second already says 2FA is off again (turned off in another tab).
      const newerRead = Date.parse(answered) + 1_000;
      queryClient.setQueryData(twoFactorKeys.status(), {
        enabled: false,
        hasPendingSetup: false,
        readAt: newerRead,
      });
      const { result } = renderHook(() => useConfirmTwoFactorEnrollment(), { wrapper });

      await act(() => result.current.mutateAsync({ code: "123456" }));

      expect(queryClient.getQueryData(twoFactorKeys.status())).toEqual({
        enabled: false,
        hasPendingSetup: false,
        readAt: newerRead,
      });
    });

    test("a refusal that proves nothing leaves it as it was", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        json(
          {
            title: "Unprocessable",
            status: 422,
            detail: "",
            invalid_params: [{ name: "code", reason: "wrong" }],
          },
          422
        )
      );
      const { queryClient, wrapper } = seededWrapper({ enabled: false, hasPendingSetup: true });
      const { result } = renderHook(() => useConfirmTwoFactorEnrollment(), { wrapper });

      await act(() => result.current.mutateAsync({ code: "123456" }).catch(() => undefined));

      expect(statusOf(queryClient)).toEqual({
        enabled: false,
        hasPendingSetup: true,
      });
    });
  });
});
