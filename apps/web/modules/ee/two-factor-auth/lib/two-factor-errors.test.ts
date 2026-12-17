import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  type TTwoFactorBannerReason,
  TWO_FACTOR_BANNERS,
  getTwoFactorStatusChange,
  toTwoFactorDialogError,
} from "./two-factor-errors";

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
    ["two_factor_change_in_progress", "change_in_progress"],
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
    ["two_factor_confirmation_incomplete", "confirmation_incomplete"],
    ["two_factor_confirmation_unknown", "confirmation_unknown"],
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

/** Echoes the key and its values, so a test sees which message was picked and what it was given. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

describe("TWO_FACTOR_BANNERS", () => {
  test.each<[TTwoFactorBannerReason, string]>([
    ["already_enabled", "workspace.settings.profile.two_factor.already_enabled"],
    ["already_disabled", "workspace.settings.profile.two_factor.already_disabled"],
    ["setup_not_started", "workspace.settings.profile.two_factor.setup_not_started"],
    ["change_in_progress", "workspace.settings.profile.two_factor.change_in_progress"],
    ["not_available", "workspace.settings.profile.two_factor.not_available"],
    ["rate_limited", "workspace.settings.profile.two_factor.rate_limited_later"],
    ["session_ended", "workspace.settings.profile.two_factor.session_ended"],
    ["unreadable", "auth.login.two_factor_unreadable"],
    ["backup_codes_unavailable", "workspace.settings.profile.two_factor.backup_codes_unavailable"],
    ["confirmation_incomplete", "workspace.settings.profile.two_factor.confirmation_incomplete"],
    ["confirmation_unknown", "workspace.settings.profile.two_factor.confirmation_unknown"],
    ["unknown", "workspace.settings.profile.two_factor.something_went_wrong"],
  ])("%s says %s", (reason, key) => {
    expect(TWO_FACTOR_BANNERS[reason].message(t, { reason })).toBe(key);
  });

  test("a rate limit with a known wait names it in minutes", () => {
    expect(TWO_FACTOR_BANNERS.rate_limited.message(t, { reason: "rate_limited", retryAfterMinutes: 3 })).toBe(
      'workspace.settings.profile.two_factor.rate_limited {"minutes":3}'
    );
  });

  test("a setup that is no longer active starts over", () => {
    expect(TWO_FACTOR_BANNERS.setup_not_started.action).toBe("start_over");
  });

  test.each<TTwoFactorBannerReason>([
    "already_enabled",
    "already_disabled",
    "not_available",
    "session_ended",
    "backup_codes_unavailable",
    "confirmation_unknown",
  ])("%s closes the dialog", (reason) => {
    expect(TWO_FACTOR_BANNERS[reason].action).toBe("close");
  });

  test.each<TTwoFactorBannerReason>([
    "change_in_progress",
    "rate_limited",
    "unreadable",
    "confirmation_incomplete",
    "unknown",
  ])("%s leaves the form filled, with no action", (reason) => {
    expect(TWO_FACTOR_BANNERS[reason].action).toBeNull();
  });

  test("only a setting changed elsewhere is a warning; every failure is an error", () => {
    const warnings = Object.entries(TWO_FACTOR_BANNERS)
      .filter(([, banner]) => banner.variant === "warning")
      .map(([reason]) => reason);
    expect(warnings).toEqual(["already_enabled", "already_disabled"]);
  });

  test("a banner that proves the setting's state says which; the others say nothing", () => {
    const states = Object.fromEntries(
      Object.entries(TWO_FACTOR_BANNERS)
        .filter(([, banner]) => banner.status !== undefined)
        .map(([reason, banner]) => [reason, banner.status])
    );
    expect(states).toEqual({
      already_enabled: { enabled: true, hasPendingSetup: false },
      backup_codes_unavailable: { enabled: true, hasPendingSetup: false },
      already_disabled: { enabled: false },
      setup_not_started: { hasPendingSetup: false },
      confirmation_incomplete: { enabled: false, hasPendingSetup: true },
    });
  });
});

describe("getTwoFactorStatusChange", () => {
  test("a failure whose banner proves the setting's state returns that state", () => {
    expect(getTwoFactorStatusChange(apiError({ status: 409, code: "two_factor_already_enabled" }))).toEqual({
      enabled: true,
      hasPendingSetup: false,
    });
    expect(
      getTwoFactorStatusChange(apiError({ status: 500, code: "two_factor_confirmation_incomplete" }))
    ).toEqual({ enabled: false, hasPendingSetup: true });
  });

  test("a field refusal or a failure that proves nothing changes nothing", () => {
    expect(
      getTwoFactorStatusChange(apiError({ status: 422, invalid_params: [{ name: "code", reason: "x" }] }))
    ).toBeUndefined();
    expect(getTwoFactorStatusChange(apiError({ status: 429 }))).toBeUndefined();
    // Another change still running says nothing about where it will leave the setting.
    expect(
      getTwoFactorStatusChange(apiError({ status: 409, code: "two_factor_change_in_progress" }))
    ).toBeUndefined();
    expect(getTwoFactorStatusChange(new Error("boom"))).toBeUndefined();
  });
});
