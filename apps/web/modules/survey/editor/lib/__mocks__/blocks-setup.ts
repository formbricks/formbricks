import { vi } from "vitest";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";

vi.mock("@paralleldrive/cuid2", () => ({
  createId: vi.fn(() => "test-cuid-" + Math.random().toString(36).substring(7)),
}));

// Mirrors the real interpolation for the one key under test; every other key passes through.
export const mockT = ((key: string, options?: { blockNumber?: number }) =>
  key === "workspace.surveys.edit.block_n" ? `Block ${options?.blockNumber}` : key) as never;

export const createMockElement = (id: string): TSurveyElement => ({
  id,
  type: TSurveyElementTypeEnum.OpenText,
  headline: { default: "Test Question" },
  required: false,
  inputType: "text",
  longAnswer: true,
  charLimit: { enabled: false },
});

export const createMockBlock = (id: string, name: string, elements: TSurveyElement[] = []): TSurveyBlock => ({
  id,
  name,
  elements,
});

export const createMockSurvey = (blocks: TSurveyBlock[] = []): TSurvey => ({
  id: "survey-1",
  createdAt: new Date(),
  updatedAt: new Date(),
  name: "Test Survey",
  type: "link",
  workspaceId: "ws-1",
  createdBy: null,
  status: "draft",
  visibility: "workspace",
  ownerId: null,
  visibilityVersion: 0,
  visibilityProjectedVersion: 0,
  visibilityChangedAt: null,
  visibilityChangedById: null,
  displayOption: "respondMultiple",
  autoClose: null,
  publishOn: null,
  closeOn: null,
  isAutoProgressingEnabled: false,
  triggers: [],
  recontactDays: null,
  displayLimit: null,
  welcomeCard: {
    enabled: false,
    headline: { default: "Welcome" },
    timeToFinish: false,
    showResponseCount: false,
  },
  questions: [],
  blocks,
  endings: [],
  hiddenFields: { enabled: false, fieldIds: [] },
  variables: [],
  styling: null,
  segment: null,
  languages: [],
  displayPercentage: null,
  isVerifyEmailEnabled: false,
  singleUse: null,
  pin: null,
  workspaceOverwrites: null,
  surveyClosedMessage: null,
  followUps: [],
  delay: 0,
  autoComplete: null,
  showLanguageSwitch: null,
  recaptcha: null,
  isBackButtonHidden: false,
  metadata: {},
  isCaptureIpEnabled: false,
  isAnonymizeResponsesEnabled: false,
  slug: null,
});
