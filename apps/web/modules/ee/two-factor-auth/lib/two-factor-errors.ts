import { V3ApiError } from "@/modules/api/lib/v3-client";

/** The fields a 2FA route can refuse with a 422. */
export type TTwoFactorField = "password" | "code" | "backupCode";

/** Why a 2FA dialog shows a banner instead of a field error. */
export type TTwoFactorBannerReason =
  | "already_enabled"
  | "already_disabled"
  | "setup_not_started"
  | "not_available"
  | "rate_limited"
  | "session_ended"
  | "unreadable"
  | "backup_codes_unavailable"
  | "unknown";

export type TTwoFactorDialogError =
  | { kind: "field"; field: TTwoFactorField }
  | { kind: "banner"; reason: TTwoFactorBannerReason; retryAfterMinutes?: number };

const FIELDS = new Set<string>(["password", "code", "backupCode"]);

/** The 409 codes of the 2FA routes, by what the dialog says about them. */
const CONFLICT_REASONS: Record<string, TTwoFactorBannerReason> = {
  two_factor_already_enabled: "already_enabled",
  two_factor_not_enabled: "already_disabled",
  two_factor_setup_not_started: "setup_not_started",
};

/** The 500 codes that mean more than "try again". */
const SERVER_REASONS: Record<string, TTwoFactorBannerReason> = {
  two_factor_unreadable: "unreadable",
  two_factor_backup_codes_unavailable: "backup_codes_unavailable",
};

const banner = (reason: TTwoFactorBannerReason): TTwoFactorDialogError => ({ kind: "banner", reason });

/**
 * What a 2FA dialog shows for a failed request: a 422 goes under its field, everything else is a banner
 * in the dialog. A reused code answers exactly like a wrong one, so the user sees the same message.
 * A 429's `Retry-After` becomes whole minutes, rounded up, so the wait shown is never too short.
 */
export const toTwoFactorDialogError = (error: unknown): TTwoFactorDialogError => {
  if (!(error instanceof V3ApiError)) return banner("unknown");

  switch (error.status) {
    case 422: {
      const field = error.invalid_params?.[0]?.name;
      return field && FIELDS.has(field)
        ? { kind: "field", field: field as TTwoFactorField }
        : banner("unknown");
    }
    case 409:
      return banner((error.code && CONFLICT_REASONS[error.code]) || "unknown");
    case 403:
      return banner("not_available");
    case 401:
      return banner("session_ended");
    case 429:
      return {
        kind: "banner",
        reason: "rate_limited",
        ...(error.retryAfter === undefined
          ? {}
          : { retryAfterMinutes: Math.max(1, Math.ceil(error.retryAfter / 60)) }),
      };
    default:
      return banner((error.code && SERVER_REASONS[error.code]) || "unknown");
  }
};

/** What the banner's one button does: get the user unstuck, or nothing (the form stays filled). */
export type TTwoFactorBannerAction = "close" | "start_over" | null;

/** Which banners offer a way out, and which leave the user to try again. */
export const getTwoFactorBannerAction = (reason: TTwoFactorBannerReason): TTwoFactorBannerAction => {
  switch (reason) {
    case "setup_not_started":
      return "start_over";
    case "already_enabled":
    case "already_disabled":
    case "not_available":
    case "session_ended":
    case "backup_codes_unavailable":
      return "close";
    default:
      return null;
  }
};
