import type { TSurveyRankingElement } from "@formbricks/types/surveys/elements";
import { getMaxRankedCap } from "@formbricks/types/surveys/validation-rule-limits";

interface TRankingOption {
  id: string;
  label: string;
}

/** Turns ranked option IDs into stored labels, with the Other slot holding typed text. */
export const selectionToRankingValue = (
  selectedIds: string[],
  options: TRankingOption[],
  otherOptionId: string | undefined,
  otherValue: string
): string[] => {
  const labels: string[] = [];

  for (const id of selectedIds) {
    if (otherOptionId !== undefined && id === otherOptionId) {
      labels.push(otherValue);
      continue;
    }
    const option = options.find((candidate) => candidate.id === id);
    if (option) labels.push(option.label);
  }

  return labels;
};

/**
 * How many options the respondent may rank, from the question's Maximum ranked rule. The spec caps
 * the ranking whatever the rules' logic, and a rule the survey schema would refuse caps nothing.
 */
export const getMaxRanked = (element: TSurveyRankingElement): number | undefined =>
  element.validation ? getMaxRankedCap(element.validation.rules, element.choices.length) : undefined;
