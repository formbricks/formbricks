import type { TFunction } from "i18next";
import type { TChoiceLabels } from "./choice-conditions";
import { describeWorkflowCondition } from "./if-else-summary";
import type { TRunDetailConditionResult } from "./run-detail-rows";

export const describeRunConditions = (
  conditions: TRunDetailConditionResult[],
  t: TFunction,
  choiceLabels: TChoiceLabels
) =>
  conditions.map(({ id, matched, condition, variableLabels }, index) => {
    const text =
      (condition ? describeWorkflowCondition(condition, t, variableLabels, choiceLabels) : null) ??
      t("workspace.workflows.run_condition_unknown", { number: index + 1 });
    return {
      id,
      text: matched
        ? t("workspace.workflows.run_condition_matched", { condition: text })
        : t("workspace.workflows.run_condition_not_matched", { condition: text }),
    };
  });
