import type { TFunction } from "i18next";

// One map from status to badge (word and colour), for every list and header that shows where a survey,
// creative, workflow, response or survey invite stands. Each feature names its own statuses as one of the statuses
// below, so the same status reads and looks the same on every screen.

export type TStatusBadgeColor = "success" | "warning" | "error" | "gray";

export interface TStatusBadge {
  label: string;
  type: TStatusBadgeColor;
}

/** Every status a status badge can name. */
export type TStatusBadgeStatus =
  | "active"
  | "scheduled"
  | "paused"
  | "closed"
  | "draft"
  | "archived"
  | "enabled"
  | "disabled"
  | "complete"
  | "notCompleted"
  | "lowQuality"
  | "inviteCreated"
  | "inviteOpened"
  | "inviteStarted"
  | "inviteCompleted"
  | "inviteExpired"
  | "inviteRevoked";

/**
 * Live is green; paused stands out in amber from closed, which is done; the rest are gray. An invite in use
 * (opened, started) is amber like a response in progress, and a revoked one red: its link was taken back.
 */
const STATUS_COLORS: Record<TStatusBadgeStatus, TStatusBadgeColor> = {
  active: "success",
  scheduled: "gray",
  paused: "warning",
  closed: "gray",
  draft: "gray",
  archived: "gray",
  enabled: "success",
  disabled: "gray",
  complete: "success",
  notCompleted: "gray",
  lowQuality: "warning",
  inviteCreated: "gray",
  inviteOpened: "warning",
  inviteStarted: "warning",
  inviteCompleted: "success",
  inviteExpired: "gray",
  inviteRevoked: "error",
};

// Literal `t()` calls, so the translation scan sees every key.
const getStatusLabel = (status: TStatusBadgeStatus, t: TFunction): string => {
  switch (status) {
    case "active":
      return t("common.active");
    case "scheduled":
      return t("common.scheduled");
    case "paused":
      return t("common.paused");
    case "closed":
      return t("common.closed");
    case "draft":
      return t("common.draft");
    case "archived":
      return t("common.archived");
    case "enabled":
      return t("common.enabled");
    case "disabled":
      return t("common.disabled");
    case "complete":
      return t("workspace.surveys.responses.status_complete");
    case "notCompleted":
      return t("workspace.surveys.responses.status_not_completed");
    case "lowQuality":
      return t("workspace.surveys.responses.low_quality");
    case "inviteCreated":
      return t("common.created");
    case "inviteOpened":
      return t("common.opened");
    case "inviteStarted":
      return t("common.started");
    case "inviteCompleted":
      return t("common.completed");
    case "inviteExpired":
      return t("common.expired");
    case "inviteRevoked":
      return t("common.revoked");
  }
  throw new Error("Unhandled status badge status", { cause: status satisfies never });
};

export const getStatusBadge = (status: TStatusBadgeStatus, t: TFunction): TStatusBadge => ({
  label: getStatusLabel(status, t),
  type: STATUS_COLORS[status],
});
