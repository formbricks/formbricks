import type { TFunction } from "i18next";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSingleCondition } from "@formbricks/types/surveys/logic";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TComboboxGroupedOption, TComboboxOption } from "@/modules/ui/components/input-combo-box";

/**
 * Returns the key, so an assertion on a group heading names the key it renders through rather than
 * the English words behind it — and a heading that came out as words is one that skipped `t()`.
 */
export const t = ((key: string) => key) as unknown as TFunction;

export const field = (
  overrides: Partial<TLinkedEmbeddedField["field"]> & { storageKey: string }
): TLinkedEmbeddedField => {
  const { storageKey, ...fieldOverrides } = overrides;
  return {
    field: {
      key: null,
      name: storageKey,
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: false,
      ...fieldOverrides,
    },
    link: { storageKey },
  };
};

export const survey = (embeddedFields: TLinkedEmbeddedField[] = []): TSurvey =>
  ({
    id: "survey1",
    endings: [],
    blocks: [
      {
        id: "block1",
        name: "Block 1",
        elements: [
          {
            id: "q_text",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Your name?" },
            required: false,
            inputType: "text",
            charLimit: { enabled: false },
          },
          {
            id: "q_number",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "How many seats?" },
            required: false,
            inputType: "number",
            charLimit: { enabled: false },
          },
          {
            id: "q_date",
            type: TSurveyElementTypeEnum.Date,
            headline: { default: "When?" },
            required: false,
            format: "M-d-y",
          },
        ],
      },
    ],
    embeddedFields,
  }) as unknown as TSurvey;

export const condition = (
  leftOperand: TSingleCondition["leftOperand"],
  operator: TSingleCondition["operator"] = "equals"
): TSingleCondition => ({ id: "c1", leftOperand, operator });

export const groupLabels = (groups: TComboboxGroupedOption[]): string[] => groups.map((group) => group.label);

export const groupNamed = (
  groups: TComboboxGroupedOption[],
  label: string
): TComboboxGroupedOption | undefined => groups.find((group) => group.label === label);

export const operatorValues = (options: TComboboxOption[]): (string | number)[] =>
  options.map((option) => option.value);
