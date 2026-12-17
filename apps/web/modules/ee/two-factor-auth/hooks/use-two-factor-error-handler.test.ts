/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TTwoFactorField } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";
import { useTwoFactorErrorHandler } from "./use-two-factor-error-handler";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const renderHandler = <TField extends TTwoFactorField>(toFormField: (field: TTwoFactorField) => TField) => {
  const form = { setValue: vi.fn(), setError: vi.fn(), setFocus: vi.fn() };
  const onBanner = vi.fn();
  const { result, rerender } = renderHook(
    ({ isPending }) => useTwoFactorErrorHandler({ form, isPending, onBanner, toFormField }),
    { initialProps: { isPending: true } }
  );
  return { form, onBanner, onError: result.current, settle: () => rerender({ isPending: false }) };
};

const refused = (field: TTwoFactorField) =>
  new V3ApiError({ status: 422, detail: "", invalid_params: [{ name: field, reason: "x" }] });

describe("useTwoFactorErrorHandler", () => {
  test("a refused field is emptied and gets its message, and takes focus only once the request settles", () => {
    const { form, onBanner, onError, settle } = renderHandler((field) => field);

    act(() => onError(refused("backupCode")));

    expect(form.setValue).toHaveBeenCalledExactlyOnceWith("backupCode", "");
    expect(form.setError).toHaveBeenCalledExactlyOnceWith("backupCode", {
      message: "workspace.settings.profile.two_factor.wrong_backup_code",
    });
    expect(form.setFocus).not.toHaveBeenCalled();
    expect(onBanner).not.toHaveBeenCalled();

    settle();
    expect(form.setFocus).toHaveBeenCalledExactlyOnceWith("backupCode");
  });

  test("a refusal goes under the field the form maps it to, with the message for what was refused", () => {
    const { form, onError, settle } = renderHandler(() => "password" as const);

    act(() => onError(refused("code")));
    settle();

    expect(form.setValue).toHaveBeenCalledExactlyOnceWith("password", "");
    expect(form.setError).toHaveBeenCalledExactlyOnceWith("password", {
      message: "workspace.settings.profile.two_factor.wrong_code",
    });
    expect(form.setFocus).toHaveBeenCalledExactlyOnceWith("password");
  });

  test("anything but a 422 is a banner and leaves the form as it is", () => {
    const { form, onBanner, onError, settle } = renderHandler((field) => field);

    act(() => onError(new V3ApiError({ status: 429, detail: "", retryAfter: 90 })));
    settle();

    expect(onBanner).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "rate_limited", retryAfterMinutes: 2 })
    );
    expect(form.setValue).not.toHaveBeenCalled();
    expect(form.setError).not.toHaveBeenCalled();
    expect(form.setFocus).not.toHaveBeenCalled();
  });
});
