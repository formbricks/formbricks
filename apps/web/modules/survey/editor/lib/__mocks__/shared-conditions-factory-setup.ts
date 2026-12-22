import { TFunction } from "i18next";
import { vi } from "vitest";
import {
  TConditionGroup,
  TSingleCondition,
  TSurveyLogicConditionsOperator,
} from "@formbricks/types/surveys/logic";
import { TSurvey, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { ConditionsUpdateCallbacks, SharedConditionsFactoryParams } from "../shared-conditions-factory";

// Mock dependencies
vi.mock("@/lib/surveyLogic/utils", () => ({
  addConditionBelow: vi.fn(
    (conditions: TConditionGroup, _resourceId: string, newCondition: TSingleCondition) => {
      // Mock implementation that adds condition
      conditions.conditions.push(newCondition);
    }
  ),
  createGroupFromResource: vi.fn((conditions: TConditionGroup, resourceId: string) => {
    // Mock implementation that creates a group
    const conditionIndex = conditions.conditions.findIndex((c) => c.id === resourceId);
    if (conditionIndex !== -1) {
      const condition = conditions.conditions[conditionIndex];
      const newGroup = {
        id: "new-group-id",
        connector: "and" as const,
        conditions: [condition],
      };
      conditions.conditions[conditionIndex] = newGroup;
    }
  }),
  duplicateCondition: vi.fn((conditions: TConditionGroup, resourceId: string) => {
    // Mock implementation that duplicates condition
    const conditionIndex = conditions.conditions.findIndex((c) => c.id === resourceId);
    if (conditionIndex !== -1) {
      const condition = conditions.conditions[conditionIndex];
      const duplicated = { ...condition, id: "duplicated-id" };
      conditions.conditions.splice(conditionIndex + 1, 0, duplicated);
    }
  }),
  removeCondition: vi.fn((conditions: TConditionGroup, resourceId: string) => {
    // Mock implementation that removes condition
    conditions.conditions = conditions.conditions.filter((c) => c.id !== resourceId);
  }),
  toggleGroupConnector: vi.fn((conditions: TConditionGroup, groupId: string) => {
    // Mock implementation that toggles connector
    const group = conditions.conditions.find((c) => c.id === groupId);
    if (group && "connector" in group) {
      group.connector = group.connector === "and" ? "or" : "and";
    }
  }),
  updateCondition: vi.fn(
    (conditions: TConditionGroup, resourceId: string, updates: Partial<TSingleCondition>) => {
      // Mock implementation that updates condition
      const conditionIndex = conditions.conditions.findIndex((c) => c.id === resourceId);
      if (conditionIndex !== -1) {
        conditions.conditions[conditionIndex] = {
          ...conditions.conditions[conditionIndex],
          ...updates,
        } as TSingleCondition;
      }
    }
  ),
}));

vi.mock("@/modules/survey/editor/lib/utils", () => ({
  getConditionValueOptions: vi.fn().mockReturnValue([
    { value: "question1", label: "Question 1", type: "element" },
    { value: "variable1", label: "Variable 1", type: "variable" },
  ]),
  getConditionOperatorOptions: vi.fn().mockReturnValue([
    { value: "equals", label: "equals" },
    { value: "notEquals", label: "not equals" },
    { value: "isEmpty", label: "is empty" },
  ]),
  getMatchValueProps: vi.fn().mockReturnValue({
    type: "text",
    placeholder: "Enter value",
  }),
  getFormatLeftOperandValue: vi.fn().mockReturnValue("Formatted value"),
  getQuestionOperatorOptions: vi.fn().mockReturnValue([
    { value: "equals", label: "equals" },
    { value: "notEquals", label: "not equals" },
    { value: "isEmpty", label: "is empty" },
  ]),
  getDefaultOperatorForElement: vi.fn().mockReturnValue("equals"),
  getElementOperatorOptions: vi.fn().mockReturnValue([
    { value: "equals", label: "equals" },
    { value: "notEquals", label: "not equals" },
    { value: "isEmpty", label: "is empty" },
  ]),
}));

vi.mock("@paralleldrive/cuid2", () => ({
  createId: vi.fn(() => "mock-id"),
}));
// Mock data
export const mockSurvey: TSurvey = {
  id: "survey1",
  name: "Test Survey",
  type: "app",
  blocks: [
    {
      id: "block1",
      elements: [
        {
          id: "question1",
          type: TSurveyQuestionTypeEnum.OpenText,
          headline: { default: "Question 1" },
          required: false,
          inputType: "text",
          charLimit: { enabled: false },
        },
        {
          id: "matrix-question",
          type: TSurveyQuestionTypeEnum.Matrix,
          headline: { default: "Matrix Question" },
          required: false,
          shuffleOption: "none",
          rows: [
            { id: "row1", label: { default: "Row 1" } },
            { id: "row2", label: { default: "Row 2" } },
          ],
          columns: [
            { id: "col1", label: { default: "Column 1" } },
            { id: "col2", label: { default: "Column 2" } },
          ],
        },
      ],
    },
  ],
  variables: [],

  styling: {},
  triggers: [],
  welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },

  hiddenFields: { enabled: false },
  displayOption: "displayOnce",
  recontactDays: null,
  displayLimit: null,
  autoClose: null,
  runOnDate: null,
  closeOnDate: null,
  delay: 0,
  autoComplete: null,

  languages: [],
  showLanguageSwitch: null,
  status: "draft",
  createdAt: new Date(),
  updatedAt: new Date(),
  createdBy: null,
  segment: null,
  pin: null,
  endings: [],
  followUps: [],
  workspaceOverwrites: null,
  displayPercentage: null,
} as unknown as TSurvey;

export const mockT = vi.fn().mockImplementation((key: string) => key);
export const mockGetDefaultOperator = vi.fn((): TSurveyLogicConditionsOperator => "equals");

export const mockConditionsChange = vi.fn();

export const defaultParams: SharedConditionsFactoryParams = {
  survey: mockSurvey,
  t: mockT as unknown as TFunction,
  getDefaultOperator: mockGetDefaultOperator,
};

export const defaultCallbacks: ConditionsUpdateCallbacks = {
  onConditionsChange: mockConditionsChange,
};
