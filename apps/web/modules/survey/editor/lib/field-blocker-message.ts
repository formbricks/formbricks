import type { TFunction } from "i18next";
import type { TEmbeddedFieldBlocker } from "@/modules/survey/editor/lib/embedded-field-removal";

/**
 * Why a field cannot be removed, as a sentence: an Embedded Data field, or a form field of a Form fields
 * question. Literal `t()` calls, so the translation scanner sees every key.
 */
export const describeFieldBlocker = (blocker: TEmbeddedFieldBlocker, name: string, t: TFunction): string => {
  switch (blocker.reason) {
    case "logic":
      return t("workspace.surveys.edit.embedded_field_used_in_logic", {
        name,
        questionIndex: blocker.elementIndex + 1,
      });
    case "startLogic":
      return t("workspace.surveys.edit.embedded_field_used_in_start_logic", { name });
    case "showIf":
      return t("workspace.surveys.edit.embedded_field_used_in_show_if", {
        name,
        questionIndex: blocker.elementIndex + 1,
      });
    case "recallWelcome":
      return t("workspace.surveys.edit.embedded_field_used_in_recall_welcome", { name });
    case "recallEnding":
      return t("workspace.surveys.edit.embedded_field_used_in_recall_ending", { name });
    case "recall":
      return t("workspace.surveys.edit.embedded_field_used_in_recall", {
        name,
        questionIndex: blocker.elementIndex + 1,
      });
    case "quota":
      return t("workspace.surveys.edit.embedded_field_used_in_quota", {
        name,
        quotaName: blocker.quotaName,
      });
    case "followUp":
      return t("workspace.surveys.edit.embedded_field_used_in_follow_up", { name });
  }
  throw new Error("Unhandled embedded field blocker", { cause: blocker satisfies never });
};
