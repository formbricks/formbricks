import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getOrganization } from "../../organization/service";
import { getSurvey } from "../../survey/service";

/**
 * Pins the Standard export end to end: `openStandardExport` with the real header assembly and row
 * builder, written by the real CSV/XLSX stream writers. Only the database and the survey/organization lookups are stubbed, so a
 * change to any header, the encoding, the line endings or the sheet name fails here.
 *
 * The later export work (Analysis export, recoding) must leave these files byte-identical; the
 * assertions are the safety net for that.
 */

vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));

vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../survey/service", () => ({ getSurvey: vi.fn() }));

vi.mock("../../organization/service", () => ({ getOrganization: vi.fn() }));

vi.mock("@/modules/survey/lib/organization", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn(() => Promise.resolve("org-123")),
}));

vi.mock("@/modules/survey/lib/survey", () => ({
  getOrganizationBilling: vi.fn(() => Promise.resolve({ limits: {} })),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsQuotasEnabled: vi.fn(() => Promise.resolve(false)),
}));

const language = (code: string, isDefault: boolean) => ({
  default: isDefault,
  enabled: true,
  language: {
    id: `lang-${code}`,
    code,
    alias: null,
    workspaceId: "ws-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  },
});

export const buildSurvey = (): TSurvey => {
  const survey = {
    id: "survey-123",
    name: "Standard Export Survey",
    workspaceId: "ws-1",
    type: "link",
    isVerifyEmailEnabled: false,
    languages: [language("en", true), language("ar", false)],
    questions: [],
    hiddenFields: { enabled: false, fieldIds: [] },
    blocks: [
      {
        id: "block-1",
        name: "Block 1",
        elements: [
          {
            id: "q-text",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Your name", ar: "اسمك" },
            required: false,
          },
          {
            id: "q-single",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Favourite colour" },
            required: false,
            shuffleOption: "none",
            choices: [
              { id: "red", label: { default: "Red", ar: "أحمر" } },
              { id: "blue", label: { default: "Blue", ar: "أزرق" } },
            ],
          },
          {
            id: "q-multi",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Fruits" },
            required: false,
            shuffleOption: "none",
            choices: [
              { id: "apple", label: { default: "Apple", ar: "تفاح" } },
              { id: "pear", label: { default: "Pear", ar: "كمثرى" } },
            ],
          },
          {
            id: "q-rank",
            type: TSurveyElementTypeEnum.Ranking,
            headline: { default: "Rank these" },
            required: false,
            shuffleOption: "none",
            choices: [
              { id: "first", label: { default: "First", ar: "الأول" } },
              { id: "second", label: { default: "Second", ar: "الثاني" } },
            ],
          },
          {
            id: "q-matrix",
            type: TSurveyElementTypeEnum.Matrix,
            headline: { default: "Rate us" },
            required: false,
            shuffleOption: "none",
            rows: [
              { id: "speed", label: { default: "Speed", ar: "السرعة" } },
              { id: "quality", label: { default: "Quality", ar: "الجودة" } },
            ],
            columns: [
              { id: "good", label: { default: "Good", ar: "جيد" } },
              { id: "great", label: { default: "Great", ar: "ممتاز" } },
            ],
          },
        ],
      },
    ],
  };
  return { ...survey, embeddedFields: embeddedFieldsFromLegacyInput(survey) } as unknown as TSurvey;
};

const baseRow = {
  surveyId: "survey-123",
  updatedAt: new Date("2026-03-01T10:00:00.000Z"),
  finished: true,
  endingId: null,
  meta: {},
  ttc: {},
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  displayId: null,
  contact: null,
  tags: [],
  quotaLinks: [],
};

export const defaultLanguageRow = {
  ...baseRow,
  id: "response-en",
  createdAt: new Date("2026-03-01T10:00:00.000Z"),
  language: "default",
  data: {
    "q-text": "Alice",
    "q-single": "Red",
    "q-multi": ["Apple", "Pear"],
    "q-rank": ["Second", "First"],
    "q-matrix": { Speed: "Good", Quality: "Great" },
  },
};

const arabicRow = {
  ...baseRow,
  id: "response-ar",
  createdAt: new Date("2026-03-01T09:00:00.000Z"),
  language: "ar",
  data: {
    "q-text": "ليلى",
    "q-single": "أزرق",
    "q-multi": ["تفاح"],
    "q-rank": ["الثاني", "الأول"],
    "q-matrix": { السرعة: "جيد", الجودة: "ممتاز" },
  },
};

export type TFindManyArgs = Prisma.ResponseFindManyArgs;
const findManyMock = mockedPrisma(prisma).response.findMany;
type TFindManyImplementation = Parameters<typeof findManyMock.mockImplementation>[0];

/** The query for responses dated ahead of now (ids only), which `openStandardExport` makes before any read. */
export const isAheadQuery = (args: TFindManyArgs) => Object.keys(args.select ?? {}).join() === "id";

/** `prisma.response.findMany`: the responses dated ahead of now are `ahead`; every other read goes to `readRows`. */
export const stubFindMany = (readRows: TFindManyImplementation, ahead: { id: string }[] = []) =>
  findManyMock.mockImplementation((args) => (isAheadQuery(args) ? Promise.resolve(ahead) : readRows(args)));

/** The reads of the responses themselves: not the query for the ones dated ahead. */
export const readCalls = () =>
  vi.mocked(prisma.response.findMany).mock.calls.filter(([args]) => !isAheadQuery(args as TFindManyArgs));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSurvey).mockResolvedValue(buildSurvey());
  vi.mocked(getOrganization).mockResolvedValue({ displayTimeZone: "UTC" } as never);
  stubFindMany(() => Promise.resolve([defaultLanguageRow, arabicRow]));
  vi.mocked(prisma.response.count).mockResolvedValue(2);
  // The newest response dated no later than now: the bound of the read, later than anything the fixtures hold.
  mockedPrisma(prisma).response.findFirst.mockResolvedValue({ createdAt: new Date("2026-04-01") });
});
