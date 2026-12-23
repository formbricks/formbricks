import type { TFunction } from "i18next";
import { CircleCheckIcon, type LucideIcon, PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import type { TSurveyStatus } from "@formbricks/types/surveys/types";
import type { TStatusBadgeStatus } from "@/modules/ui/components/survey-status-indicator/lib/status-badge";

// Where a survey stands and how it changes: the status its badge names, the changes its status control
// offers (a button that names the change, with the other change behind its arrow, or the same changes in
// the survey list's row menu), and the toast that repeats the verb.

/**
 * The status a survey's badge names, the same in the list, the summary and a contact's responses. An
 * archived survey reads Archived whatever its status; a paused survey with a publish date reads Scheduled.
 */
/** A date as the survey reaches the client: a Date on the server, an ISO string once serialized. */
type TSurveyDateField = Date | string | null;

export const getSurveyBadgeStatus = (survey: {
  status: TSurveyStatus;
  publishOn?: TSurveyDateField;
  archivedAt?: TSurveyDateField;
}): TStatusBadgeStatus => {
  if (survey.archivedAt) return "archived";
  switch (survey.status) {
    case "draft":
      return "draft";
    case "inProgress":
      return "active";
    case "paused":
      return survey.publishOn ? "scheduled" : "paused";
    case "completed":
      return "closed";
  }
  throw new Error("Unhandled survey status", { cause: survey.status satisfies never });
};

export type TSurveyStatusAction = "pause" | "resume" | "reopen" | "close";

export interface TSurveyStatusActionItem {
  action: TSurveyStatusAction;
  to: Exclude<TSurveyStatus, "draft">;
}

const ACTION_TARGETS: Record<TSurveyStatusAction, TSurveyStatusActionItem["to"]> = {
  pause: "paused",
  resume: "inProgress",
  reopen: "inProgress",
  close: "completed",
};

const item = (action: TSurveyStatusAction): TSurveyStatusActionItem => ({
  action,
  to: ACTION_TARGETS[action],
});

/**
 * The changes offered from a status, the button's first: Active is paused (or closed), Paused is resumed
 * (or closed), Closed is reopened (or paused, in one save, without going live in between). A draft is
 * published from the editor, so it has none.
 */
export const getSurveyStatusActions = (status: TSurveyStatus): TSurveyStatusActionItem[] => {
  switch (status) {
    case "inProgress":
      return [item("pause"), item("close")];
    case "paused":
      return [item("resume"), item("close")];
    case "completed":
      return [item("reopen"), item("pause")];
    case "draft":
      return [];
  }
  throw new Error("Unhandled survey status", { cause: status satisfies never });
};

/** The icon before a change where it sits in a menu. */
export const SURVEY_STATUS_ACTION_ICONS: Record<TSurveyStatusAction, LucideIcon> = {
  pause: PauseIcon,
  resume: PlayIcon,
  reopen: RotateCcwIcon,
  close: CircleCheckIcon,
};

export const getSurveyStatusActionLabel = (action: TSurveyStatusAction, t: TFunction): string => {
  switch (action) {
    case "pause":
      return t("workspace.surveys.status_action_pause");
    case "resume":
      return t("workspace.surveys.status_action_resume");
    case "reopen":
      return t("workspace.surveys.status_action_reopen");
    case "close":
      return t("workspace.surveys.status_action_close");
  }
  throw new Error("Unhandled survey status action", { cause: action satisfies never });
};

/**
 * The toast after a status change, from the status it had and the one it now has. A survey that comes back
 * paused with a publish date was scheduled, not resumed. Undefined when nothing changed.
 */
export const getSurveyStatusToast = (
  from: TSurveyStatus,
  result: { status: TSurveyStatus; publishOn: Date | string | null },
  t: TFunction
): string | undefined => {
  switch (result.status) {
    case "paused":
      if (result.publishOn) return t("workspace.surveys.status_toast_scheduled");
      return from === "paused" ? undefined : t("workspace.surveys.status_toast_paused");
    case "inProgress":
      if (from === "completed") return t("workspace.surveys.status_toast_reopened");
      return from === "inProgress" ? undefined : t("workspace.surveys.status_toast_resumed");
    case "completed":
      return from === "completed" ? undefined : t("workspace.surveys.status_toast_closed");
    case "draft":
      return undefined;
  }
  throw new Error("Unhandled survey status", { cause: result.status satisfies never });
};
