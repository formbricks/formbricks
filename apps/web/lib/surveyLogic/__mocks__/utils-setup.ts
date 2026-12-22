import { vi } from "vitest";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TConditionGroup } from "@formbricks/types/surveys/logic";

vi.mock("@/lib/i18n/utils", () => ({
  getLocalizedValue: (label: { default: string }) => label.default,
}));
vi.mock("@paralleldrive/cuid2", () => ({
  createId: () => "fixed-id",
}));
export const mockSurvey: TJsWorkspaceStateSurvey = {
  id: "cm9gptbhg0000192zceq9ayuc",
  name: "Start from scratch‌‌‍‍‌‍‍‌‌‌‌‍‍‍‌‌‌‌‌‌‌‌‍‌‍‌‌",
  type: "link",
  status: "inProgress",
  welcomeCard: {
    enabled: false,
    headline: {
      default: "Welcome!‌‌‍‍‌‍‍‍‌‌‌‍‍‌‌‌‌‌‌‌‌‌‍‌‍‌‌",
    },
    buttonLabel: {
      default: "Next‌‌‍‍‌‍‍‍‌‌‌‍‍‌‌‍‌‌‌‌‌‌‍‌‍‌‌",
    },
    timeToFinish: false,
    showResponseCount: false,
  },
  blocks: [
    {
      id: "block1",
      name: "Block 1",
      elements: [
        {
          id: "vjniuob08ggl8dewl0hwed41",
          type: TSurveyElementTypeEnum.OpenText,
          headline: {
            default: "What would you like to know?‌‌‍‍‌‍‍‍‌‌‌‍‍‌‍‍‌‌‌‌‌‌‍‌‍‌‌",
          },
          required: true,
          charLimit: { enabled: false },
          inputType: "email",
          placeholder: {
            default: "example@email.com",
          },
        },
      ],
    },
  ],
  questions: [],
  endings: [
    {
      id: "gt1yoaeb5a3istszxqbl08mk",
      type: "endScreen",
      headline: {
        default: "Thank you!‌‌‍‍‌‍‍‍‌‌‌‍‍‌‌‍‍‌‌‌‌‌‍‌‍‌‌",
      },
      subheader: {
        default: "We appreciate your feedback.‌‌‍‍‌‍‍‍‌‌‌‍‍‌‍‌‌‌‌‌‌‌‍‌‍‌‌",
      },
      buttonLink: "https://formbricks.com",
      buttonLabel: {
        default: "Create your own Survey‌‌‍‍‌‍‍‍‌‌‌‍‍‌‍‌‍‌‌‌‌‌‍‌‍‌‌",
      },
    },
  ],
  hiddenFields: {
    enabled: true,
    fieldIds: [],
  },
  variables: [
    {
      id: "v",
      name: "num",
      type: "number",
      value: 0,
    },
  ],
  // The rows are the only thing `getSurveyEmbeddedFields` reads since ENG-2412, so a fixture that
  // declares a variable has to carry the matching row — that is what a real survey read returns.
  embeddedFields: embeddedFieldsFromLegacyInput({
    variables: [{ id: "v", name: "num", type: "number", value: 0 }],
  }),
  displayOption: "displayOnce",
  recontactDays: null,
  displayLimit: null,
  autoClose: null,
  delay: 0,
  displayPercentage: null,
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  workspaceOverwrites: null,
  styling: null,
  showLanguageSwitch: null,
  languages: [],
  triggers: [],
  segment: null,
  recaptcha: null,
};

/** Overridden by several cases below; the rows have to match, since they are what is read. */
export const TWO_VARIABLES = [
  { id: "numVar", name: "numberVar", type: "number" as const, value: 5 },
  { id: "textVar", name: "textVar", type: "text" as const, value: "hello" },
];

export const simpleGroup = (): TConditionGroup => ({
  id: "g1",
  connector: "and",
  conditions: [
    {
      id: "c1",
      leftOperand: { type: "hiddenField", value: "f1" },
      operator: "equals",
      rightOperand: { type: "static", value: "v1" },
    },
    {
      id: "c2",
      leftOperand: { type: "hiddenField", value: "f2" },
      operator: "equals",
      rightOperand: { type: "static", value: "v2" },
    },
  ],
});
