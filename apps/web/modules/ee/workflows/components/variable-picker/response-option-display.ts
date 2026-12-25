import type { TFunction } from "i18next";
import { CalendarClockIcon, type LucideIcon, VariableIcon, WebhookIcon } from "lucide-react";
import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import {
  type TWorkflowResponseSection,
  type TWorkflowVariableGroup,
  type TWorkflowVariableOption,
  getWorkflowStepGroupLabel,
} from "@/modules/ee/workflows/lib/variable-picker";
import {
  EMBEDDED_FIELD_ICON_BY_DATA_TYPE,
  getReservedFieldIcon,
} from "@/modules/embedded-data/lib/field-display";
import { elementIconMapping } from "@/modules/survey/components/element-form-input/components/recall-item-select";

/**
 * A response Variable's icon, the one the survey editor's field pickers draw for it: the question
 * type, an Embedded Data field's data type, or a built-in (Survey info) field's own icon. Undefined
 * for anything else (payload, step outputs), which keep their own.
 */
export const getResponseOptionIcon = (
  iconKey: TWorkflowVariableOption["iconKey"]
): LucideIcon | undefined => {
  if (!iconKey) return undefined;
  if (iconKey.startsWith("dataType:")) {
    return EMBEDDED_FIELD_ICON_BY_DATA_TYPE[iconKey.slice("dataType:".length) as TEmbeddedDataType];
  }
  if (iconKey.startsWith("reserved:")) return getReservedFieldIcon(iconKey.slice("reserved:".length));
  return iconKey in elementIconMapping
    ? elementIconMapping[iconKey as keyof typeof elementIconMapping]
    : undefined;
};

/** The survey editor's field group headings (toSentenceFieldGroups), with the same labels. */
export const getResponseSectionLabel = (section: TWorkflowResponseSection, t: TFunction): string => {
  switch (section) {
    case "questions":
      return t("common.questions");
    case "hiddenFields":
      return t("common.hidden_fields");
    case "embeddedData":
      return t("common.embedded_data");
    case "surveyInfo":
      return t("workspace.surveys.edit.flow.survey_info");
  }
  throw new Error("Unhandled workflow response section", { cause: section satisfies never });
};

/**
 * A Variable group's heading, by where its Variables come from: the payload, the schedule, a section of
 * the response, or an earlier step ("Create survey invite · <step name>"). The @ picker and the Send to
 * field both head their groups with it.
 */
export const getWorkflowVariableGroupLabel = (group: TWorkflowVariableGroup, t: TFunction): string => {
  const { kind } = group;
  switch (kind) {
    case "payload":
      return t("workspace.workflows.variable_group_payload");
    case "schedule":
      return t("workspace.workflows.schedule_trigger");
    case "response":
      return getResponseSectionLabel(group.section, t);
    case "step":
      return getWorkflowStepGroupLabel(group, t);
  }
  throw new Error("Unhandled workflow variable group", { cause: kind satisfies never });
};

/** A Variable's icon in a group: the payload's and the schedule's own, else the response field's. */
export const getWorkflowVariableOptionIcon = (
  group: Pick<TWorkflowVariableGroup, "kind">,
  option: Pick<TWorkflowVariableOption, "iconKey">
): LucideIcon => {
  if (group.kind === "payload") return WebhookIcon;
  if (group.kind === "schedule") return CalendarClockIcon;
  return getResponseOptionIcon(option.iconKey) ?? VariableIcon;
};
