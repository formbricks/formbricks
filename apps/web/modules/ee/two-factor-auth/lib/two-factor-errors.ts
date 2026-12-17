import type { TFunction } from "i18next";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TTwoFactorStatus } from "@/modules/ee/two-factor-auth/lib/query";

/** The fields a 2FA route can refuse with a 422. */
export type TTwoFactorField = "password" | "code" | "backupCode";

/** Why a 2FA dialog shows a banner instead of a field error. */
export type TTwoFactorBannerReason =
  | "already_enabled"
  | "already_disabled"
  | "setup_not_started"
  | "change_in_progress"
  | "not_available"
  | "rate_limited"
  | "session_ended"
  | "unreadable"
  | "backup_codes_unavailable"
  | "confirmation_incomplete"
  | "confirmation_unknown"
  | "unknown";

/** A banner in a 2FA dialog: why it shows, and for a 429 how long to wait. */
export type TTwoFactorBanner = { reason: TTwoFactorBannerReason; retryAfterMinutes?: number };

export type TTwoFactorDialogError =
  | { kind: "field"; field: TTwoFactorField }
  | ({ kind: "banner" } & TTwoFactorBanner);

const FIELDS = new Set<string>(["password", "code", "backupCode"]);

/** The 409 codes of the 2FA routes, by what the dialog says about them. */
const CONFLICT_REASONS: Record<string, TTwoFactorBannerReason> = {
  two_factor_already_enabled: "already_enabled",
  two_factor_not_enabled: "already_disabled",
  two_factor_setup_not_started: "setup_not_started",
  two_factor_change_in_progress: "change_in_progress",
};

/** The 500 codes that mean more than "try again". */
const SERVER_REASONS: Record<string, TTwoFactorBannerReason> = {
  two_factor_unreadable: "unreadable",
  two_factor_backup_codes_unavailable: "backup_codes_unavailable",
  two_factor_confirmation_incomplete: "confirmation_incomplete",
  two_factor_confirmation_unknown: "confirmation_unknown",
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
      return banner((error.code ? CONFLICT_REASONS[error.code] : undefined) ?? "unknown");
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
      return banner((error.code ? SERVER_REASONS[error.code] : undefined) ?? "unknown");
  }
};

/** What the banner's one button does: get the user unstuck by closing the dialog, or by starting over. */
export type TTwoFactorBannerAction = "close" | "start_over";

interface TTwoFactorBannerConfig {
  /** The banner's text. Lib code can't call hooks, so the component passes its own `t`. */
  readonly message: (t: TFunction, banner: TTwoFactorBanner) => string;
  /** The banner's one button, or none: the form stays filled for another try. */
  readonly action: TTwoFactorBannerAction | null;
  /** A warning says the setting changed elsewhere; an error says the request failed. */
  readonly variant: "warning" | "error";
  /** What the banner proves about the 2FA setting: the settings switch follows it. */
  readonly status?: Partial<TTwoFactorStatus>;
}

/** Everything a 2FA dialog shows and does for each banner. */
export const TWO_FACTOR_BANNERS: Readonly<Record<TTwoFactorBannerReason, TTwoFactorBannerConfig>> = {
  already_enabled: {
    message: (t) => t("workspace.settings.profile.two_factor.already_enabled"),
    action: "close",
    variant: "warning",
    status: { enabled: true, hasPendingSetup: false },
  },
  already_disabled: {
    message: (t) => t("workspace.settings.profile.two_factor.already_disabled"),
    action: "close",
    variant: "warning",
    status: { enabled: false },
  },
  setup_not_started: {
    message: (t) => t("workspace.settings.profile.two_factor.setup_not_started"),
    action: "start_over",
    variant: "error",
    status: { hasPendingSetup: false },
  },
  // Another 2FA change on the account held the lock for the whole wait. What that change will do isn't
  // known, so the switch keeps what it showed, and the form stays for a retry once it finishes.
  change_in_progress: {
    message: (t) => t("workspace.settings.profile.two_factor.change_in_progress"),
    action: null,
    variant: "error",
  },
  not_available: {
    message: (t) => t("workspace.settings.profile.two_factor.not_available"),
    action: "close",
    variant: "error",
  },
  rate_limited: {
    message: (t, { retryAfterMinutes }) =>
      retryAfterMinutes === undefined
        ? t("workspace.settings.profile.two_factor.rate_limited_later")
        : t("workspace.settings.profile.two_factor.rate_limited", { minutes: retryAfterMinutes }),
    action: null,
    variant: "error",
  },
  session_ended: {
    message: (t) => t("workspace.settings.profile.two_factor.session_ended"),
    action: "close",
    variant: "error",
  },
  unreadable: {
    message: (t) => t("auth.login.two_factor_unreadable"),
    action: null,
    variant: "error",
  },
  // The confirmation went through, so 2FA is on, but its backup codes can't be shown.
  backup_codes_unavailable: {
    message: (t) => t("workspace.settings.profile.two_factor.backup_codes_unavailable"),
    action: "close",
    variant: "error",
    status: { enabled: true, hasPendingSetup: false },
  },
  // The code was right, but 2FA couldn't be turned on: the setup is pending again, and the next code
  // confirms it, so the form stays for it.
  confirmation_incomplete: {
    message: (t) => t("workspace.settings.profile.two_factor.confirmation_incomplete"),
    action: null,
    variant: "error",
    status: { enabled: false, hasPendingSetup: true },
  },
  // The code was right, but whether 2FA ended up on couldn't be read: the switch keeps what it showed, and
  // only a reload (the page reads the setting) says which.
  confirmation_unknown: {
    message: (t) => t("workspace.settings.profile.two_factor.confirmation_unknown"),
    action: "close",
    variant: "error",
  },
  unknown: {
    message: (t) => t("workspace.settings.profile.two_factor.something_went_wrong"),
    action: null,
    variant: "error",
  },
};

/** What a failed 2FA request proves about the setting, if anything: its banner's `status`. */
export const getTwoFactorStatusChange = (error: unknown): Partial<TTwoFactorStatus> | undefined => {
  const dialogError = toTwoFactorDialogError(error);
  return dialogError.kind === "banner" ? TWO_FACTOR_BANNERS[dialogError.reason].status : undefined;
};
