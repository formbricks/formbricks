import type { TFunction } from "i18next";
import type { CreativeDisplayStatusZodType } from "@formbricks/api-v3-schemas";
import type { TSurveyStatus } from "@formbricks/types/surveys/types";
import type { TWorkflowStatus } from "@formbricks/workflows";

// One map from status to badge (word and colour), for every list and header that shows where a survey,
// creative, workflow or response stands. Each status a subject can be in is first named as one of the
// shared statuses below, so the same status reads and looks the same on every screen.

export type TStatusBadgeColor = "success" | "warning" | "gray";

export interface TStatusBadge {
  label: string;
  type: TStatusBadgeColor;
}

type TSharedStatus =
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
const STATUS_COLORS: Record<TSharedStatus, TStatusBadgeColor> = {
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
const getStatusLabel = (status: TSharedStatus, t: TFunction): string => {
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
};

export type TResponseStatus = "complete" | "notCompleted" | "lowQuality";

export type TStatusBadgeSubject =
  | {
      kind: "survey";
      status: TSurveyStatus;
      /** A paused survey with a publish date reads Scheduled. */
      isScheduled?: boolean;
      isArchived?: boolean;
    }
  | { kind: "creative"; status: CreativeDisplayStatusZodType }
  | { kind: "workflow"; status: TWorkflowStatus }
  | { kind: "response"; status: TResponseStatus };

const SURVEY_STATUSES: Record<TSurveyStatus, TSharedStatus> = {
  draft: "draft",
  inProgress: "active",
  paused: "paused",
  completed: "closed",
};

const CREATIVE_STATUSES: Record<CreativeDisplayStatusZodType, TSharedStatus> = {
  draft: "draft",
  scheduled: "scheduled",
  active: "active",
  paused: "paused",
  closed: "closed",
  archived: "archived",
};

const WORKFLOW_STATUSES: Record<TWorkflowStatus, TSharedStatus> = {
  draft: "draft",
  enabled: "enabled",
  disabled: "disabled",
  archived: "archived",
};

const toSharedStatus = (subject: TStatusBadgeSubject): TSharedStatus => {
  switch (subject.kind) {
    case "survey":
      if (subject.isArchived) return "archived";
      if (subject.status === "paused" && subject.isScheduled) return "scheduled";
      return SURVEY_STATUSES[subject.status];
    case "creative":
      return CREATIVE_STATUSES[subject.status];
    case "workflow":
      return WORKFLOW_STATUSES[subject.status];
    case "response":
      return subject.status;
  }
};

export const getStatusBadge = (subject: TStatusBadgeSubject, t: TFunction): TStatusBadge => {
  const status = toSharedStatus(subject);
  return { label: getStatusLabel(status, t), type: STATUS_COLORS[status] };
};
