import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TResponseData } from "@formbricks/types/responses";
import { TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";
import { TSurvey } from "@formbricks/types/surveys/types";

// Mock dependencies
vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

vi.mock("../quotas", () => ({
  getQuotas: vi.fn(),
}));

vi.mock("../utils", () => ({
  evaluateQuotas: vi.fn(),
  handleQuotas: vi.fn(),
}));

export type MockTx = {
  $transaction: ReturnType<typeof vi.fn>;
  response: {
    findUnique: ReturnType<typeof vi.fn>;
  };
};
export const mockSurveyId = "survey123";
const mockQuotaId = "quota123";
const mockEndingCardId = "ending123";

export const mockSurvey: TSurvey = {
  id: mockSurveyId,
  name: "Test Survey",
  type: "link",
  status: "inProgress",
  visibility: "workspace",
  ownerId: null,
  visibilityVersion: 0,
  visibilityProjectedVersion: 0,
  visibilityChangedAt: null,
  visibilityChangedById: null,
  welcomeCard: {
    enabled: false,
    headline: { default: "Welcome!" },
    buttonLabel: { default: "Next" },
    timeToFinish: false,
    showResponseCount: false,
  },
  questions: [
    {
      id: "q1",
      type: TSurveyQuestionTypeEnum.OpenText,
      headline: { default: "What's your age?" },
      required: true,
      charLimit: {},
      inputType: "number",
      longAnswer: false,
      buttonLabel: { default: "Next" },
      placeholder: { default: "Enter age" },
    },
  ],
  endings: [
    {
      id: mockEndingCardId,
      type: "endScreen",
      headline: { default: "Thank you!" },
      subheader: { default: "Survey completed" },
      buttonLink: "https://example.com",
      buttonLabel: { default: "Done" },
    },
  ],
  hiddenFields: { enabled: true, fieldIds: [] },
  variables: [],
  displayOption: "displayOnce",
  recontactDays: null,
  displayLimit: null,
  autoClose: null,
  delay: 0,
  displayPercentage: null,
  isBackButtonHidden: false,
  isAutoProgressingEnabled: false,
  publishOn: null,
  closeOn: null,
  workspaceOverwrites: null,
  styling: null,
  showLanguageSwitch: null,
  languages: [],
  triggers: [],
  segment: null,
  recaptcha: null,
  createdAt: new Date("2024-01-01"),
  autoComplete: null,
  createdBy: null,
  followUps: [],
  isVerifyEmailEnabled: false,
  surveyClosedMessage: null,
  singleUse: null,
  pin: null,
  workspaceId: "workspace123",
  metadata: {},
  updatedAt: new Date("2024-01-01"),
  blocks: [],
  isCaptureIpEnabled: false,
  isAnonymizeResponsesEnabled: false,
  slug: null,
};

export const mockQuota: TSurveyQuota = {
  id: mockQuotaId,
  createdAt: new Date("2024-01-01"),
  updatedAt: new Date("2024-01-01"),
  surveyId: mockSurveyId,
  name: "Age 18-25 Quota",
  limit: 50,
  logic: {
    connector: "and",
    conditions: [
      {
        id: "c1",
        leftOperand: { type: "element", value: "q1" },
        operator: "isGreaterThanOrEqual",
        rightOperand: { type: "static", value: 18 },
      },
    ],
  },
  action: "endSurvey",
  endingCardId: mockEndingCardId,
  countPartialSubmissions: false,
};

export const mockResponseData: TResponseData = {
  q1: "22",
};

export let mockTx: MockTx;

export const resetEvaluationServiceMocks = () => {
  vi.clearAllMocks();

  mockTx = {
    $transaction: vi.fn(),
    response: {
      findUnique: vi.fn(),
    },
  };
  vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
    cb(mockTx)) as never);
};
