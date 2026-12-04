import type { TFunction } from "i18next";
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
