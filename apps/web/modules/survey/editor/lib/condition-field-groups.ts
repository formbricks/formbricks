import type { TFunction } from "i18next";
import type { TComboboxGroupedOption, TComboboxOption } from "@/modules/ui/components/input-combo-box";

/**
 * The rule editor's and the show-if popovers' first selector (ENG-6969 T6): the fields in the groups
 * the rule sentence talks about, Questions, Embedded Data and Survey info, each row with its type icon
 * and code. Passed-in and calculated fields share the one Embedded Data group, as in the shared pickers
 * (quotas, ENG-7501). Regroups `getConditionValueOptions`, whose "Auto-captured" heading the shared
 * pickers keep: only the grouping changes here, never what is offered.
 */
export const toSentenceFieldGroups = (
  groups: TComboboxGroupedOption[],
  t: TFunction
): TComboboxGroupedOption[] => {
  const optionsOf = (value: string): TComboboxOption[] =>
    groups.find((group) => group.value === value)?.options ?? [];
  const known = new Set(["elements", "embeddedData", "reservedFields"]);

  const sentenceGroups: TComboboxGroupedOption[] = [
    { label: t("common.questions"), value: "elements", options: optionsOf("elements") },
    { label: t("common.embedded_data"), value: "embeddedData", options: optionsOf("embeddedData") },
    {
      label: t("workspace.surveys.edit.flow.survey_info"),
      value: "reservedFields",
      options: optionsOf("reservedFields"),
    },
    // Anything else the shared list grows later is kept, after these.
    ...groups.filter((group) => !known.has(String(group.value))),
  ];

  return sentenceGroups.filter((group) => group.options.length > 0);
};
