import "@/lib/__mocks__/database";
import { prisma } from "@/lib/__mocks__/database";
import { vi } from "vitest";
import { type TOutcomeCleanupRow, reconcileResponseOutcomes } from "../hub-outcome";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/env", () => ({ env: { HUB_API_KEY: "hub-key", HUB_API_URL: "http://hub.test" } }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
// The select and the row-to-response mapping are the response service's; the rows are already responses.
vi.mock("@/lib/response/service", () => ({
  responseSelection: {},
  mapResponsePrismaToResponse: (row: unknown) => row,
}));
vi.mock("@/lib/feedback-source/service", () => ({
  getFeedbackSourcesBySurveyId: vi.fn(),
  updateFeedbackSource: vi.fn(),
}));
// The Hub boundary: every call the job makes to the Hub goes through these four.
vi.mock("@/modules/hub/service", () => ({
  createFeedbackRecordsBatch: vi.fn(),
  listFeedbackRecords: vi.fn(),
  updateFeedbackRecord: vi.fn(),
  deleteFeedbackRecord: vi.fn(),
}));

export const { getSurvey } = await import("@/lib/survey/service");
export const { getFeedbackSourcesBySurveyId } = await import("@/lib/feedback-source/service");
export const { createFeedbackRecordsBatch, listFeedbackRecords, updateFeedbackRecord, deleteFeedbackRecord } =
  await import("@/modules/hub/service");

/**
 * The reconcile job with the Hub replaced by call-recording mocks at `modules/hub/service.ts`; only the
 * database reads are faked besides. What this proves is the job's decisions and the Hub calls they produce
 * (which calls, with what arguments, in which order). It does not prove the SQL of the queue (see the
 * integration test) or the behaviour of the real Hub service.
 */

export const TENANT = "dir-1";
export const SURVEY = "survey-1";
const NOW = new Date("2030-01-10T10:00:00.000Z");

export type TRow = {
  id: string;
  outcome: "lowQuality" | null;
  finished: boolean;
  surveyId: string;
  data: Record<string, unknown>;
  updatedAt: Date;
};

export const survey = (overrides: Record<string, unknown> = {}) => ({
  id: SURVEY,
  name: "Product Feedback",
  type: "link",
  languages: [],
  visibility: "workspace",
  visibilityProjectedVersion: 1,
  visibilityVersion: 1,
  blocks: [
    {
      id: "b1",
      name: "Block",
      elements: [
        { id: "el-text", type: "openText", headline: { default: "How can we improve?" } },
        { id: "el-nps", type: "nps", headline: { default: "How likely to recommend?" } },
      ],
    },
  ],
  ...overrides,
});

export const source = (overrides: Record<string, unknown> = {}) => ({
  id: "source-1",
  type: "formbricks_survey",
  status: "active",
  feedbackDirectoryId: TENANT,
  formbricksMappings: [
    { id: "m1", surveyId: SURVEY, elementId: "el-text", hubFieldType: "text", customFieldLabel: null },
    { id: "m2", surveyId: SURVEY, elementId: "el-nps", hubFieldType: "nps", customFieldLabel: null },
  ],
  ...overrides,
});

/** The response as the database hands it to the job. */
export const dbRow = (row: TRow) => ({
  ...row,
  createdAt: NOW,
  endingId: null,
  meta: {},
  ttc: {},
  variables: {},
  contactAttributes: null,
  singleUseId: null,
  language: "en",
  displayId: null,
  contact: null,
  tags: [],
});

export const outcomeRow = (
  responseId: string,
  overrides: Partial<TOutcomeCleanupRow> = {}
): TOutcomeCleanupRow => ({
  id: `cleanup-${responseId}`,
  tenantIds: [TENANT],
  responseIds: [responseId],
  ...overrides,
});

export const budget = (remaining = 100_000) => ({ remaining, deadline: Date.now() + 60_000 });

export const hubOk = (data: unknown) => ({ data, error: null }) as never;
export const hubError = (status: number, code?: string) =>
  ({ data: null, error: { status, message: `hub ${status}`, detail: "", code } }) as never;

/** A record as the Hub lists it. */
export const hubRecord = (id: string, submissionId: string, fieldId = "el-text") => ({
  id,
  tenant_id: TENANT,
  source_type: "formbricks_survey",
  source_id: SURVEY,
  submission_id: submissionId,
  field_id: fieldId,
});

/** Every Hub call so far, in the order they were made, e.g. `list`, `delete:h1`, `create:2`. */
export const hubCalls = (): string[] =>
  (
    [
      ["list", listFeedbackRecords, () => ""],
      ["delete", deleteFeedbackRecord, (args: unknown[]) => `:${String(args[0])}`],
      ["update", updateFeedbackRecord, (args: unknown[]) => `:${String(args[0])}`],
      ["create", createFeedbackRecordsBatch, (args: unknown[]) => `:${(args[0] as unknown[]).length}`],
    ] as const
  )
    .flatMap(([label, fn, detail]) =>
      vi.mocked(fn).mock.calls.map((args, i) => ({
        order: vi.mocked(fn).mock.invocationCallOrder[i],
        text: `${label}${detail(args as unknown[])}`,
      }))
    )
    .sort((a, b) => a.order - b.order)
    .map(({ text }) => text);

/** Every record the job asked the Hub to create, across all calls. */
export const createdRecords = () =>
  vi.mocked(createFeedbackRecordsBatch).mock.calls.flatMap(([records]) => records);

export const run = async (...rows: TOutcomeCleanupRow[]) => reconcileResponseOutcomes(rows, budget());
export const resultOf = (results: Awaited<ReturnType<typeof run>>, row: TOutcomeCleanupRow) =>
  results.get(row.id);

export let responses: Map<string, TRow>;

export const addResponse = (id: string, overrides: Partial<TRow> = {}): TRow => {
  const row: TRow = {
    id,
    outcome: null,
    finished: true,
    surveyId: SURVEY,
    data: { "el-text": `answer of ${id}`, "el-nps": 9 },
    updatedAt: NOW,
    ...overrides,
  };
  responses.set(id, row);
  return row;
};

/** The next listings the Hub answers with, one page per call; an empty page once they run out. */
export let listPages: unknown[];

export const resetHubOutcomeMocks = () => {
  vi.clearAllMocks();
  responses = new Map();
  listPages = [];

  vi.mocked(listFeedbackRecords).mockImplementation(() =>
    Promise.resolve(hubOk({ data: listPages.shift() ?? [] }))
  );
  vi.mocked(deleteFeedbackRecord).mockResolvedValue(hubOk({ deleted: true }));
  vi.mocked(updateFeedbackRecord).mockResolvedValue(hubOk({ id: "existing" }));
  vi.mocked(createFeedbackRecordsBatch).mockImplementation((inputs: unknown[]) =>
    Promise.resolve({
      results: inputs.map(() => hubOk({ id: "created" })),
    })
  );
  vi.mocked(getSurvey).mockResolvedValue(survey() as never);
  vi.mocked(getFeedbackSourcesBySurveyId).mockResolvedValue([source()] as never);
  vi.mocked(prisma.response.findMany).mockImplementation(((args: { where: { id: { in: string[] } } }) =>
    Promise.resolve(
      args.where.id.in.flatMap((id) => (responses.has(id) ? [dbRow(responses.get(id) as TRow)] : []))
    )) as never);
};
