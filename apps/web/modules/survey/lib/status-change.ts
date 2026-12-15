import type { TFunction } from "i18next";
import type { TSurveyStatus } from "@formbricks/types/surveys/types";

// The status control of a published survey (D3): a button that names the change, with the other change
// behind its arrow, and a toast that repeats the verb.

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
 * (or closed), Closed is reopened. A draft is published from the editor, so it has none.
 */
export const getSurveyStatusActions = (status: TSurveyStatus): TSurveyStatusActionItem[] => {
  switch (status) {
    case "inProgress":
      return [item("pause"), item("close")];
    case "paused":
      return [item("resume"), item("close")];
    case "completed":
      return [item("reopen")];
    case "draft":
      return [];
  }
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
};
