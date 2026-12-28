import { vi } from "vitest";
import { TOrganization } from "@formbricks/types/organizations";
import { TSurveyCreateInputWithWorkspaceId, TSurveyQuestionTypeEnum } from "@formbricks/types/surveys/types";

// Mock dependencies
vi.mock("@/app/lib/api/response", () => ({
  responses: {
    forbiddenResponse: vi.fn((message) => new Response(message, { status: 403 })),
  },
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsSpamProtectionEnabled: vi.fn(),
}));

vi.mock("@/modules/survey/follow-ups/lib/utils", () => ({
  getSurveyFollowUpsPermission: vi.fn(),
}));

vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/survey/utils", () => ({
  getElementsFromBlocks: vi.fn((blocks: { elements: unknown[] }[]) =>
    blocks.flatMap((block) => block.elements)
  ),
}));

export const mockOrganization: TOrganization = {
  id: "test-org",
  name: "Test Organization",
  createdAt: new Date(),
  updatedAt: new Date(),
  billing: {
    stripeCustomerId: null,
    limits: {
      workspaces: 3,
      monthly: {
        responses: 1500,
      },
    },
    usageCycleAnchor: new Date(),
  },
  isAISmartToolsEnabled: false,
};

export const baseSurveyData: TSurveyCreateInputWithWorkspaceId = {
  name: "Test Survey",
  workspaceId: "mockWorkspaceId",
  questions: [
    {
      id: "q1",
      type: TSurveyQuestionTypeEnum.OpenText,
      headline: { default: "Q1" },
      required: false,
      charLimit: {},
      inputType: "text",
    },
  ],
  endings: [],
  languages: [],
  type: "link",
  welcomeCard: { enabled: false, showResponseCount: false, timeToFinish: false },
  blocks: [],
  followUps: [],
  isAutoProgressingEnabled: false,
};
