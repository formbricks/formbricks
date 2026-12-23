import type { TFunction } from "i18next";

// One map from status to badge (word and colour), for every list and header that shows where a survey,
// creative, workflow or response stands. Each feature names its own statuses as one of the statuses
// below, so the same status reads and looks the same on every screen.

export type TStatusBadgeColor = "success" | "warning" | "gray";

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
  | "lowQuality";

/** Live is green; paused stands out in amber from closed, which is done; the rest are gray. */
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
  }
  throw new Error("Unhandled status badge status", { cause: status satisfies never });
};

export const getStatusBadge = (status: TStatusBadgeStatus, t: TFunction): TStatusBadge => ({
  label: getStatusLabel(status, t),
  type: STATUS_COLORS[status],
});
