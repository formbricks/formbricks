import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";

const defaultLanguage = {
  default: true,
  enabled: true,
  language: {
    id: "lang123456789012345678901",
    code: "en",
    alias: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    workspaceId: "workspace12345678901234567",
  },
};

export const baseSurvey: TJsWorkspaceStateSurvey = {
  id: "survey12345678901234567890",
  name: "Offline Resume Survey",
  type: "link",
  status: "inProgress",
  questions: [],
  blocks: [
    {
      id: "block-1",
      elements: [
        {
          id: "q1",
          type: TSurveyElementTypeEnum.OpenText,
          required: false,
        },
      ],
      logic: [],
    },
    {
      id: "block-2",
      elements: [
        {
          id: "q2",
          type: TSurveyElementTypeEnum.OpenText,
          required: false,
        },
      ],
      logic: [],
    },
  ],
  endings: [{ id: "ending-1" }],
  welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
  variables: [],
  styling: { overwriteThemeStyling: false },
  recontactDays: null,
  displayLimit: null,
  displayPercentage: null,
  languages: [defaultLanguage],
  segment: null,
  hiddenFields: { enabled: false, fieldIds: [] },
  workspaceOverwrites: null,
  triggers: [],
  displayOption: "displayOnce",
  showLanguageSwitch: false,
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  recaptcha: {
    enabled: false,
  },
} as unknown as TJsWorkspaceStateSurvey;

export const makeProgress = (overrides: Record<string, unknown> = {}) => ({
  surveyId: baseSurvey.id,
  blockId: "block-2",
  responseData: { q1: "saved-answer" },
  ttc: { q1: 111 },
  currentVariables: { savedVar: "saved" },
  history: ["block-1"],
  selectedLanguage: "en",
  surveyStateSnapshot: {
    responseId: null,
    displayId: "display1234567890123456789",
    surveyId: baseSurvey.id,
    singleUseId: null,
    userId: null,
    contactId: null,
    responseAcc: {
      finished: false,
      data: { q1: "saved-answer" },
      ttc: { q1: 111 },
      variables: { savedVar: "saved" },
    },
  },
  updatedAt: Date.now(),
  ...overrides,
});

/** `src` is not in the URL, so a rule on "src is not set" fires as the survey opens. */
export const startRule = (target: string) => ({
  id: "startrule000000000000001",
  conditions: {
    id: "startgroup00000000000001",
    connector: "and",
    conditions: [
      {
        id: "startcond000000000000001",
        leftOperand: { type: "hiddenField", value: "src" },
        operator: "isNotSet",
      },
    ],
  },
  actions: [{ id: "startaction0000000000001", objective: "jumpToBlock", target }],
});

export const flowSurvey = (overrides: Record<string, unknown>) =>
  ({
    ...baseSurvey,
    hiddenFields: { enabled: true, fieldIds: ["src"] },
    ...overrides,
  }) as unknown as TJsWorkspaceStateSurvey;

// block-2 marks every response that submits it Low quality.
export const markingSurvey = flowSurvey({
  blocks: [
    baseSurvey.blocks[0],
    {
      ...baseSurvey.blocks[1],
      logic: [
        {
          id: "lowqrule0000000000000001",
          conditions: { id: "lowqgroup000000000000001", connector: "and", conditions: [] },
          actions: [{ id: "lowqaction00000000000001", objective: "markLowQuality" }],
        },
      ],
    },
  ],
});
