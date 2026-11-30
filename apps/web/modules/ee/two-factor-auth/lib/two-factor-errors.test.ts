import { describe, expect, test } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { getTwoFactorBannerAction, toTwoFactorDialogError } from "./two-factor-errors";

const apiError = (fields: Partial<ConstructorParameters<typeof V3ApiError>[0]> & { status: number }) =>
  new V3ApiError({ detail: "", ...fields });

describe("toTwoFactorDialogError", () => {
  test.each(["password", "code", "backupCode"] as const)("a 422 on %s goes under that field", (field) => {
    expect(
      toTwoFactorDialogError(apiError({ status: 422, invalid_params: [{ name: field, reason: "x" }] }))
    ).toEqual({
      kind: "field",
      field,
    });
  });

  test("a 422 on a field the dialog doesn't have is a generic banner", () => {
    expect(
      toTwoFactorDialogError(apiError({ status: 422, invalid_params: [{ name: "other", reason: "x" }] }))
    ).toEqual({
      kind: "banner",
      reason: "unknown",
    });
    expect(toTwoFactorDialogError(apiError({ status: 422 }))).toEqual({ kind: "banner", reason: "unknown" });
  });

  test.each([
    ["two_factor_already_enabled", "already_enabled"],
    ["two_factor_not_enabled", "already_disabled"],
    ["two_factor_setup_not_started", "setup_not_started"],
    [undefined, "unknown"],
    ["something_else", "unknown"],
  ])("a 409 with code %s is the %s banner", (code, reason) => {
    expect(toTwoFactorDialogError(apiError({ status: 409, code }))).toEqual({ kind: "banner", reason });
  });

  test("403 and 401 are banners", () => {
    expect(toTwoFactorDialogError(apiError({ status: 403 }))).toEqual({
      kind: "banner",
      reason: "not_available",
    });
    expect(toTwoFactorDialogError(apiError({ status: 401 }))).toEqual({
      kind: "banner",
      reason: "session_ended",
    });
  });

  test.each([
    [1, 1],
    [60, 1],
    [61, 2],
    [3600, 60],
  ])("a 429 with Retry-After %i s waits %i whole minutes, rounded up", (retryAfter, minutes) => {
    expect(toTwoFactorDialogError(apiError({ status: 429, retryAfter }))).toEqual({
      kind: "banner",
      reason: "rate_limited",
      retryAfterMinutes: minutes,
    });
  });

  test("a 429 without Retry-After names no wait", () => {
    expect(toTwoFactorDialogError(apiError({ status: 429 }))).toEqual({
      kind: "banner",
      reason: "rate_limited",
    });
  });

  test.each([
    ["two_factor_unreadable", "unreadable"],
    ["two_factor_backup_codes_unavailable", "backup_codes_unavailable"],
    [undefined, "unknown"],
  ])("a 500 with code %s is the %s banner", (code, reason) => {
    expect(toTwoFactorDialogError(apiError({ status: 500, code }))).toEqual({ kind: "banner", reason });
  });

  test("a network failure or a non-API error is the generic banner", () => {
    expect(toTwoFactorDialogError(apiError({ status: 0, code: "network_error" }))).toEqual({
      kind: "banner",
      reason: "unknown",
    });
    expect(toTwoFactorDialogError(new Error("boom"))).toEqual({ kind: "banner", reason: "unknown" });
  });
});

describe("getTwoFactorBannerAction", () => {
  test("a setup that is no longer active starts over", () => {
    expect(getTwoFactorBannerAction("setup_not_started")).toBe("start_over");
  });

  test.each([
    "already_enabled",
    "already_disabled",
    "not_available",
    "session_ended",
    "backup_codes_unavailable",
  ] as const)("%s closes the dialog", (reason) => {
    expect(getTwoFactorBannerAction(reason)).toBe("close");
  });

  test.each(["rate_limited", "unreadable", "unknown"] as const)(
    "%s leaves the form filled, with no action",
    (reason) => {
      expect(getTwoFactorBannerAction(reason)).toBeNull();
    }
  );
});
