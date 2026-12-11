import { beforeEach, vi } from "vitest";
import type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";

export const { logger } = await import("@formbricks/logger");
export type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";

export type { TFeedbackSourceFormbricksMapping } from "@formbricks/types/feedback-source";

export type { TResponse } from "@formbricks/types/responses";

export type { TSurvey } from "@formbricks/types/surveys/types";
export type { FeedbackRecordCreateParams } from "@/modules/hub";
export const { transformResponseToFeedbackRecords } = await import("./transform");

// Deliberately unmocked: @/lib/i18n/utils — the real getLocalizedValue has NO default-language
// fallback, and an earlier mock that added one hid a bug where default-language responses
// carrying a concrete code (e.g. "en-US") never matched choice labels keyed "default".

vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@formbricks/types/surveys/validation", () => ({
  getTextContent: (str: string) => str,
}));

vi.mock("@/lib/survey/utils", () => ({
  getElementsFromBlocks: (blocks: Array<{ elements: unknown[] }>) =>
    blocks.flatMap((block) => block.elements),
}));

const NOW = new Date("2026-02-24T10:00:00.000Z");

// Minimal TSurveyLanguage[] for a survey whose default language is en-US with Arabic enabled.
const bilingualLanguages = [
  { language: { code: "en-US" }, default: true, enabled: true },
  { language: { code: "ar" }, default: false, enabled: true },
];

const mockSurvey = {
  id: "survey-1",
  name: "Product Feedback",
  type: "link",
  blocks: [
    {
      elements: [
        { id: "el-text", type: "openText", headline: { default: "How can we improve?" } },
        { id: "el-nps", type: "nps", headline: { default: "How likely to recommend?" } },
        { id: "el-rating", type: "rating", headline: { default: "Rate your experience" } },
        { id: "el-date", type: "date", headline: { default: "When did you visit?" } },
        { id: "el-bool", type: "consent", headline: { default: "Do you agree?" } },
        {
          id: "el-multi",
          type: "multipleChoiceMulti",
          headline: { default: "Select features" },
        },
      ],
    },
  ],
} as unknown as TSurvey;

const mockTenantId = "cmp2f6428000504la7iyh87h1";

// Populated the way the public response endpoint populates it: source/url/action come from the
// client, userAgent/ipAddress are derived server-side, and country is the client's code or the CDN's.
const mockMeta = {
  source: "link",
  url: "https://app.example.com/s/survey-1?token=secret",
  userAgent: { browser: "Chrome", os: "macOS", device: "desktop" },
  country: "PT",
  action: "Clicked pricing CTA",
  ipAddress: "203.0.113.7",
};

const mockResponse = {
  id: "resp-1",
  createdAt: NOW,
  data: {
    "el-text": "Great product!",
    "el-nps": 9,
    "el-rating": 4,
    "el-date": "2026-01-15",
    "el-bool": "true",
    "el-multi": ["feat-a", "feat-b"],
  },
  language: "en",
  contact: { userId: "user-42" },
  finished: true,
  ttc: { "el-text": 4_000, _total: 45_500 },
  meta: mockMeta,
} as unknown as TResponse;

const createMapping = (
  overrides: Partial<TFeedbackSourceFormbricksMapping> &
    Pick<TFeedbackSourceFormbricksMapping, "elementId" | "hubFieldType">
): TFeedbackSourceFormbricksMapping => ({
  id: `mapping-${overrides.elementId}`,
  createdAt: NOW,
  feedbackSourceId: "conn-1",
  workspaceId: "env-1",
  surveyId: "survey-1",
  customFieldLabel: null,
  ...overrides,
});

const allMappings: TFeedbackSourceFormbricksMapping[] = [
  createMapping({ elementId: "el-text", hubFieldType: "text" }),
  createMapping({ elementId: "el-nps", hubFieldType: "nps" }),
  createMapping({ elementId: "el-rating", hubFieldType: "rating" }),
  createMapping({ elementId: "el-date", hubFieldType: "date" }),
  createMapping({ elementId: "el-bool", hubFieldType: "boolean" }),
  createMapping({ elementId: "el-multi", hubFieldType: "categorical" }),
];

beforeEach(() => {
  vi.clearAllMocks();
});

export {
  NOW,
  bilingualLanguages,
  mockSurvey,
  mockTenantId,
  mockMeta,
  mockResponse,
  createMapping,
  allMappings,
};
