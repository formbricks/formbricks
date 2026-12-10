import type { TFunction } from "i18next";
import { RESERVED_FIELD_CATALOG } from "@formbricks/types/embedded-data-resolver";
import type { TRecallExtraGroup } from "@/modules/ui/components/editor/components/recall-source";
import {
  type TWorkflowVariableGroup,
  getWorkflowStepGroupLabel,
  getWorkflowVariableChipLabel,
} from "./variable-picker";

/**
 * The earlier steps' outputs as extra groups of the survey recall picker, which a Response completed
 * email body keeps for its answers, Embedded Data and auto-captured fields (5.3 "The link inserted with
 * @"): one group per step, headed as in the Variable picker ("Create invite · Invite the customer"),
 * each output inserted as the token and chip the Variable picker writes.
 */
export const getStepOutputRecallGroups = (
  groups: readonly TWorkflowVariableGroup[],
  t: TFunction
): TRecallExtraGroup[] =>
  groups.flatMap((group) => {
    if (group.kind !== "step") return [];
    const options = group.options
      .filter((option) => option.isPickable)
      .map((option) => ({
        id: option.path,
        label: getWorkflowVariableChipLabel(option),
        type: "variable" as const,
      }));
    return options.length > 0 ? [{ label: getWorkflowStepGroupLabel(group, t), options }] : [];
  });

/** The built-in values the survey's own recall picker offers: every catalog entry not only the server knows. */
const SURVEY_PICKER_RESERVED_NAMES: ReadonlySet<string> = new Set(
  RESERVED_FIELD_CATALOG.filter((entry) => entry.availability !== "server").map((entry) => entry.name)
);

/**
 * The Survey info values the survey recall picker leaves out, as one extra group of a Response completed
 * email body's picker (5.6): the values only the server knows (Response ID, Country, Duration, Invite ID…)
 * and the two only Workflows read (Response link, Contact ID). The survey picker drops them because a
 * survey's recall renders while the respondent answers; a run sends its email after the response is
 * stored, so they are known. The ones it already offers (URL, Language, UTM…) aren't repeated.
 */
export const getSurveyInfoRecallGroup = (
  groups: readonly TWorkflowVariableGroup[],
  t: TFunction
): TRecallExtraGroup[] => {
  const options = groups.flatMap((group) =>
    group.kind === "response" && group.section === "surveyInfo"
      ? group.options
          .filter((option) => option.isPickable)
          .filter((option) => !SURVEY_PICKER_RESERVED_NAMES.has(option.path.slice("response.".length)))
          .map((option) => ({
            id: option.path,
            label: getWorkflowVariableChipLabel(option),
            type: "variable" as const,
          }))
      : []
  );
  return options.length > 0 ? [{ label: t("workspace.surveys.edit.flow.survey_info"), options }] : [];
};
