/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createQueryWrapper, jsonResponse as json } from "@/modules/api/lib/hook-test-utils";
import {
  useConfirmTwoFactorEnrollment,
  useIsTwoFactorChangePending,
  useRemoveTwoFactor,
  useStartTwoFactorEnrollment,
} from "./use-two-factor-mutations";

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
});
