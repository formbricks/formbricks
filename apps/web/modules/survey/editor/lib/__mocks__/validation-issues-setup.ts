import { TFunction } from "i18next";
import { vi } from "vitest";
import { TSurvey } from "@formbricks/types/surveys/types";

vi.mock("@/lib/utils/recall", async (importOriginal) => ({
  ...(await importOriginal()),
  getElementsWithEmptyFallbackValue: vi.fn(),
}));

// Echoes the key, with its options when there are any, so a test sees both what was said and about what.
export const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}:${JSON.stringify(options)}` : key) as TFunction;

const buildLanguage = (id: string, code: string, isDefault: boolean) => ({
  language: {
    id,
    code,
    alias: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    workspaceId: "cl9dsxhzt0000qz0h5z6z6z62",
  },
  default: isDefault,
  enabled: true,
});

export const buildSurvey = (blocks: Record<string, unknown>[], overrides: Record<string, unknown> = {}) =>
  ({
    id: "cl9dsxhzt0000qz0h5z6z6z61",
    createdAt: new Date(),
    updatedAt: new Date(),
    name: "Survey",
    type: "link",
    workspaceId: "cl9dsxhzt0000qz0h5z6z6z62",
    createdBy: null,
    visibility: "workspace",
    ownerId: null,
    visibilityVersion: 0,
    visibilityProjectedVersion: 0,
    visibilityChangedAt: null,
    visibilityChangedById: null,
    status: "draft",
    publishOn: null,
    closeOn: null,
    displayOption: "displayOnce",
    autoClose: null,
    triggers: [],
    recontactDays: null,
    displayLimit: null,
    welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
    questions: [],
    blocks,
    endings: [],
    hiddenFields: { enabled: false },
    delay: 0,
    displayPercentage: null,
    autoComplete: null,
    surveyClosedMessage: null,
    workspaceOverwrites: null,
    recaptcha: null,
    singleUse: null,
    styling: null,
    segment: null,
    languages: [
      buildLanguage("cl9dsxhzt0000qz0h5z6z6z6a", "en", true),
      buildLanguage("cl9dsxhzt0000qz0h5z6z6z6b", "de", false),
    ],
    showLanguageSwitch: false,
    isVerifyEmailEnabled: false,
    variables: [],
    followUps: [],
    isBackButtonHidden: false,
    isAutoProgressingEnabled: true,
    metadata: {},
    slug: null,
    isCaptureIpEnabled: false,
    isAnonymizeResponsesEnabled: false,
    ...overrides,
  }) as unknown as TSurvey;

export const openText = (
  headline: Record<string, string | undefined>,
  extra: Record<string, unknown> = {}
) => ({
  id: "q1",
  type: "openText",
  headline,
  required: false,
  inputType: "text",
  charLimit: { enabled: false },
  ...extra,
});

export const block = (elements: Record<string, unknown>[], name = "Block 1") => ({
  id: "block1",
  name,
  elements,
});

export const ruleWithJump = (target: string, withValue: boolean) => ({
  id: "rule1",
  conditions: {
    id: "cl9dsxhzt0000qz0h5z6z6c01",
    connector: "and",
    conditions: [
      {
        id: "cl9dsxhzt0000qz0h5z6z6c02",
        leftOperand: { type: "element", value: "q1" },
        operator: "equals",
        ...(withValue ? { rightOperand: { type: "static", value: "x" } } : {}),
      },
    ],
  },
  actions: [{ id: "cl9dsxhzt0000qz0h5z6z6c03", objective: "jumpToBlock", target }],
});
