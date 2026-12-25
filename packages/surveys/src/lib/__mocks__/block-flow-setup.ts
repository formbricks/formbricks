import { vi } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { type TConditionGroup } from "@formbricks/types/surveys/logic";
import { type TAdvanceFromBlockInput, advanceFromBlock } from "../block-flow";

vi.mock("@/lib/i18n", () => ({
  getLocalizedValue: vi.fn((value, language) =>
    typeof value === "object" ? value[language] || value["default"] || "" : value
  ),
}));

export const element = (id: string, extra: { showIf?: TConditionGroup; required?: boolean } = {}) => ({
  id,
  type: TSurveyElementTypeEnum.OpenText,
  headline: { default: id },
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
  ...extra,
});

export const block = (
  id: string,
  extra: {
    logic?: TSurveyBlockLogic[];
    logicFallback?: string;
    showIf?: TConditionGroup;
    elements?: ReturnType<typeof element>[];
  } = {}
) => ({
  id,
  name: id,
  elements: [element(`${id}-q`)],
  ...extra,
});

export const answerEquals = (elementId: string, value: string) => ({
  id: `cond-${elementId}`,
  connector: "and" as const,
  conditions: [
    {
      id: `c-${elementId}`,
      operator: "equals" as const,
      leftOperand: { type: "element" as const, value: elementId },
      rightOperand: { type: "static" as const, value },
    },
  ],
});

export const rule = (id: string, when: string, actions: TSurveyBlockLogic["actions"]): TSurveyBlockLogic => ({
  id,
  conditions: answerEquals("b1-q", when),
  actions,
});

const scoreVariables = [{ id: "score", name: "score", type: "number" as const, value: 0 }];

export const makeSurvey = (
  blocks: ReturnType<typeof block>[],
  endings: string[] = ["end1", "end2"]
): TJsWorkspaceStateSurvey =>
  ({
    id: "survey1",
    name: "Survey",
    blocks,
    endings: endings.map((id) => ({ id, type: "endScreen", headline: { default: id } })),
    variables: scoreVariables,
    embeddedFields: embeddedFieldsFromLegacyInput({ variables: scoreVariables }),
    welcomeCard: { enabled: false },
    languages: [],
  }) as unknown as TJsWorkspaceStateSurvey;

export const advance = (survey: TJsWorkspaceStateSurvey, overrides: Partial<TAdvanceFromBlockInput> = {}) =>
  advanceFromBlock({
    survey,
    blockId: "b1",
    responseData: {},
    submittedData: { "b1-q": "a" },
    variables: {},
    selectedLanguage: "default",
    reservedFieldValues: {},
    ...overrides,
  });

export const hiddenFieldIsSet = (fieldId: string): TConditionGroup => ({
  id: `set-${fieldId}`,
  connector: "and",
  conditions: [
    {
      id: `c-set-${fieldId}`,
      operator: "isSet",
      leftOperand: { type: "hiddenField", value: fieldId },
    },
  ],
});

export const addToScore = (id: string, amount: number): TSurveyBlockLogic["actions"][number] => ({
  id,
  objective: "calculate",
  variableId: "score",
  operator: "add",
  value: { type: "static", value: amount },
});

export const always = (id: string, actions: TSurveyBlockLogic["actions"]): TSurveyBlockLogic => ({
  id,
  conditions: { id: `g-${id}`, connector: "and", conditions: [] },
  actions,
});
