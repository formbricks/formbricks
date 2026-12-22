import { expect, vi } from "vitest";
import { TSurvey, TSurveySummary } from "@formbricks/types/surveys/types";
import { TLanguage } from "@formbricks/types/workspace";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getElementSummary } from "../surveySummary";
import { convertFloatTo2Decimal } from "../utils";

export type TSummaryEntry = TSurveySummary["summary"][number];
export type TSummaryResponse = Parameters<typeof getElementSummary>[2][number];

/** Response rows holding values `TResponseData` does not allow, for tests of how the summary copes. */
export const malformedResponses = (responses: unknown[]) => responses as TSummaryResponse[];

/** The summary entries whose `type` can be `TType` (a multiple-choice entry covers two types). */
type TSummaryOf<TType, TEntry = TSummaryEntry> = TEntry extends { type: infer TEntryType }
  ? TType extends TEntryType
    ? TEntry
    : never
  : never;

/** Checks the summary entry's type and narrows it to that type, so a test can read its fields. */
export const asSummaryOf = <TType extends TSummaryEntry["type"]>(
  entry: TSummaryEntry | undefined,
  type: TType
) => {
  expect(entry?.type).toBe(type);
  return entry as TSummaryOf<TType>;
};

vi.mock("@/lib/display/service", () => ({
  getDisplayCountBySurveyId: vi.fn(),
}));
vi.mock("@/lib/i18n/utils", () => ({
  getLocalizedValue: vi.fn((value: Record<string, string> | undefined, lang: string) => {
    // Handle the case when value is undefined or null
    if (!value) return "";
    return value[lang] || value.default || "";
  }),
}));
vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectoryId: vi.fn(() => Promise.resolve("directory-1")),
}));
vi.mock("@/lib/response/where-clause", () => ({
  buildWhereClause: vi.fn(() => ({})),
}));
vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));
vi.mock("@/lib/surveyLogic/utils", () => ({
  evaluateLogic: vi.fn(),
  performActions: vi.fn(() => ({ jumpTarget: undefined, requiredElementIds: [], calculations: {} })),
}));
vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    response: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey", () => ({
  getQuotasSummary: vi.fn(),
}));

vi.mock("../utils", () => ({
  convertFloatTo2Decimal: vi.fn((num: number | null | undefined) =>
    num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
  ),
}));

export const mockSurveyId = "survey_123";

export const mockBaseSurvey: TSurvey = {
  id: mockSurveyId,
  name: "Test Survey",
  blocks: [],
  questions: [],
  welcomeCard: { enabled: false, headline: { default: "Welcome" } } as unknown as TSurvey["welcomeCard"],
  endings: [],
  hiddenFields: { enabled: false, fieldIds: [] },
  languages: [
    { language: { id: "lang1", code: "en" } as unknown as TLanguage, default: true, enabled: true },
  ],
  variables: [],
  autoClose: null,
  triggers: [],
  status: "inProgress",
  type: "app",
  styling: {},
  segment: null,
  recontactDays: null,
  autoComplete: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  displayOption: "displayOnce",
  displayPercentage: null,
  singleUse: null,
  surveyClosedMessage: null,
  pin: null,
  createdBy: "user_123",
  isVerifyEmailEnabled: false,
  workspaceOverwrites: null,
  showLanguageSwitch: false,
  isBackButtonHidden: false,
  followUps: [],
  recaptcha: { enabled: false, threshold: 0.5 },
} as unknown as TSurvey;

export const mockResponses: TSummaryResponse[] = [
  {
    id: "res1",
    data: { q1: "Answer 1" },
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: { q1: 100, _total: 100 },
    finished: true,
  },
  {
    id: "res2",
    data: { q1: "Answer 2" },
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: { q1: 150, _total: 150 },
    finished: true,
  },
  {
    id: "res3",
    data: {},
    updatedAt: new Date(),
    contact: null,
    contactAttributes: {},
    language: "en",
    ttc: {},
    finished: false,
  },
];

export const mockQuotas = [
  {
    id: "quota1",
    name: "Quota 1",
    limit: 10,
    count: 5,
    percentage: 50,
  },
  {
    id: "quota2",
    name: "Quota 2",
    limit: 20,
    count: 10,
    percentage: 50,
  },
];

export const resetSurveySummaryMocks = () => {
  vi.mocked(getLocalizedValue).mockImplementation((val, _) => val?.default || "");
  vi.mocked(convertFloatTo2Decimal).mockImplementation((num) =>
    num !== undefined && num !== null ? parseFloat(num.toFixed(2)) : 0
  );
  // React cache is already mocked globally - no need to mock it again
};
