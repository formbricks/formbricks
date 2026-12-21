import { beforeEach, describe, expect, test, vi } from "vitest";
import { ErrorCode } from "@formbricks/cache";
import { putJobBackFirst, putJobBackLater } from "@formbricks/jobs";
import type { JobExecutionContext, TFeedbackSourceImportJobData } from "@formbricks/jobs";
import type { TFeedbackSourceWithMappings } from "@formbricks/types/feedback-source";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TResponseCursor } from "../response/pagination";
import { getFeedbackSourceImportRevision } from "./import";
import {
  FEEDBACK_SOURCE_IMPORT_PROGRESS_TTL_MS,
  FEEDBACK_SOURCE_IMPORT_SLICE_MS,
  FeedbackSourceImportRetryableError,
  processFeedbackSourceImportJob,
} from "./import-job";

const { store, mockCacheSet } = vi.hoisted(() => {
  const store = new Map<string, { value: string; ttlMs?: number }>();
  type TSetResult = { ok: true; data: undefined } | { ok: false; error: { code: string } };
  const mockCacheSet = vi.fn(async (key: string, value: unknown, ttlMs?: number): Promise<TSetResult> => {
    store.set(key, { value: JSON.stringify(value), ttlMs });
    return { ok: true, data: undefined };
  });
  return { store, mockCacheSet };
});

// An in-memory Redis behind the cache facade: values go through JSON as they do in Redis, so a stored
// cursor's `createdAt` comes back as a string, exactly as the handler will read it after a restart.
vi.mock("@/lib/cache", () => ({
  cache: {
    get: vi.fn(async (key: string) => {
      const entry = store.get(key);
      return { ok: true, data: entry ? JSON.parse(entry.value) : null };
    }),
    set: mockCacheSet,
    del: vi.fn(async (keys: string[]) => {
      for (const key of keys) store.delete(key);
      return { ok: true, data: undefined };
    }),
  },
}));

vi.unmock("crypto");
vi.mock("../response/service", () => ({ getResponses: vi.fn() }));
vi.mock("./reconcile", async (importOriginal) => ({
  // The real classifier, so a page's retryable failures are told apart as the job sees them.
  isRetryableOnLaterImportRun: (await importOriginal<typeof import("./reconcile")>())
    .isRetryableOnLaterImportRun,
  reconcileFeedbackRecords: vi.fn(),
}));
vi.mock("./transform", () => ({ transformResponseToFeedbackRecords: vi.fn() }));
vi.mock("./service", () => ({ getFeedbackSourceWithMappingsById: vi.fn() }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
vi.mock("@/lib/survey/visibility/outbound", () => ({ findNotWorkspaceVisibleSurveyIds: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { getResponses } = vi.mocked(await import("../response/service"));
const { reconcileFeedbackRecords } = vi.mocked(await import("./reconcile"));
const { transformResponseToFeedbackRecords } = vi.mocked(await import("./transform"));
const { getFeedbackSourceWithMappingsById } = vi.mocked(await import("./service"));
const { getSurvey } = vi.mocked(await import("@/lib/survey/service"));
const { findNotWorkspaceVisibleSurveyIds } = vi.mocked(await import("@/lib/survey/visibility/outbound"));
const { logger } = await import("@formbricks/logger");

const WORKSPACE_ID = "cm8cmpnjj000108jfdr9wksp1";
const OTHER_WORKSPACE_ID = "cm8cmpnjj000108jfdr9wksp2";
const FEEDBACK_SOURCE_ID = "cm8cmpnjj000108jfdr9fsrc1";
const SURVEY_ID = "cm8cmpnjj000108jfdr9srvy1";
const JOB_ID = "job-import-1";
const PROGRESS_KEY = `fb:feedback_source_import:${JOB_ID}:progress`;
const NOW = new Date("2026-12-01T10:00:00.000Z");

const feedbackSource: TFeedbackSourceWithMappings = {
  id: FEEDBACK_SOURCE_ID,
  createdAt: NOW,
  updatedAt: NOW,
  name: "Survey source",
  type: "formbricks_survey",
  status: "active",
  importMode: "completedOnly",
  elementScope: "specific",
  workspaceId: WORKSPACE_ID,
  feedbackDirectoryId: "cm8cmpnjj000108jfdr9dirc1",
  lastSyncAt: null,
  createdBy: null,
  creatorName: null,
  formbricksMappings: [
    {
      id: "mapping-1",
      createdAt: NOW,
      feedbackSourceId: FEEDBACK_SOURCE_ID,
      workspaceId: WORKSPACE_ID,
      surveyId: SURVEY_ID,
      elementId: "el-1",
      hubFieldType: "text",
      customFieldLabel: null,
    },
  ],
  fieldMappings: [],
};

const survey = { id: SURVEY_ID, workspaceId: WORKSPACE_ID, blocks: [] } as unknown as TSurvey;
const data: TFeedbackSourceImportJobData = {
  configRevision: getFeedbackSourceImportRevision(feedbackSource, SURVEY_ID),
  feedbackSourceId: FEEDBACK_SOURCE_ID,
  surveyId: SURVEY_ID,
  workspaceId: WORKSPACE_ID,
};

const context = (isStopping = () => false): JobExecutionContext => ({
  attempt: 1,
  jobId: JOB_ID,
  jobName: "feedback-source-import.process",
  maxAttempts: 3,
  queueName: "background-jobs",
  isStopping,
});

const atSecond = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
// Two full pages and a short third one, newest first as `getResponses` sorts them.
const rows = Array.from({ length: 120 }, (_, i) => ({
  id: `r${i}`,
  createdAt: atSecond(1000 - i),
  outcome: null,
}));

/** Serves pages of `rows` after the cursor, like the real keyset query. */
const serveRows = () => {
  getResponses.mockImplementation((async (
    _surveyId: string,
    limit: number,
    _offset: number,
    _filter: unknown,
    cursor?: TResponseCursor
  ) => {
    const start = cursor ? rows.findIndex((row) => row.id === cursor.id) + 1 : 0;
    return rows.slice(start, start + limit);
  }) as never);
};

const cursorsRead = () => getResponses.mock.calls.map((call) => call[4]);

describe("processFeedbackSourceImportJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    // `clearAllMocks` keeps a test's own `mockResolvedValue`; reset restores the in-memory `set`.
    mockCacheSet.mockReset();
    store.clear();
    findNotWorkspaceVisibleSurveyIds.mockResolvedValue([]);
    getFeedbackSourceWithMappingsById.mockResolvedValue(feedbackSource);
    getSurvey.mockResolvedValue(survey);
    transformResponseToFeedbackRecords.mockReturnValue([{ field: "record" }] as never);
    reconcileFeedbackRecords.mockImplementation(async (records: unknown[]) => ({
      created: records.length,
      reconciled: 0,
      superseded: 0,
      failures: [],
    }));
    serveRows();
  });

  test("imports every page, logs the totals and forgets its progress", async () => {
    const outcome = await processFeedbackSourceImportJob(data, context());

    expect(outcome).toBeUndefined();
    expect(cursorsRead()).toEqual([
      undefined,
      { id: "r49", createdAt: rows[49].createdAt },
      { id: "r99", createdAt: rows[99].createdAt },
    ]);
    // A completedOnly source skips partial responses.
    expect(getResponses.mock.calls[0].slice(0, 4)).toEqual([SURVEY_ID, 50, 0, { finished: true }]);
    expect(reconcileFeedbackRecords).toHaveBeenCalledWith(
      expect.any(Array),
      feedbackSource.feedbackDirectoryId,
      {
        snapshotAt: expect.any(Date),
      }
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: JOB_ID, successes: 120, failures: 0, skipped: 0 }),
      "Historical feedback import finished"
    );
    expect(store.has(PROGRESS_KEY)).toBe(false);
  });

  test("stores the cursor and running totals after each page, with a TTL", async () => {
    let stopAfterFirstPage = false;
    reconcileFeedbackRecords.mockImplementation(async (records: unknown[]) => {
      stopAfterFirstPage = true;
      return { created: records.length, reconciled: 0, superseded: 0, failures: [] };
    });

    await processFeedbackSourceImportJob(
      data,
      context(() => stopAfterFirstPage)
    );

    expect(mockCacheSet).toHaveBeenCalledTimes(1);
    const stored = store.get(PROGRESS_KEY);
    expect(stored?.ttlMs).toBe(FEEDBACK_SOURCE_IMPORT_PROGRESS_TTL_MS);
    expect(JSON.parse(stored!.value)).toEqual({
      cursor: { id: "r49", createdAt: rows[49].createdAt.toISOString() },
      totals: { successes: 50, failures: 0, skipped: 0 },
    });
  });

  test("a stopping process finishes the page it is on and puts the job back first", async () => {
    let pagesRead = 0;
    getResponses.mockImplementation((async (...args: Parameters<typeof getResponses>) => {
      pagesRead += 1;
      const start = args[4] ? rows.findIndex((row) => row.id === args[4]!.id) + 1 : 0;
      return rows.slice(start, start + 50);
    }) as never);

    const outcome = await processFeedbackSourceImportJob(
      data,
      context(() => pagesRead >= 1)
    );

    expect(outcome).toEqual(putJobBackFirst());
    expect(getResponses).toHaveBeenCalledTimes(1);
    expect(reconcileFeedbackRecords).toHaveBeenCalledTimes(1);
    expect(store.has(PROGRESS_KEY)).toBe(true);
  });

  test("stops before the next page when the survey mappings changed between runs", async () => {
    const outcome = await processFeedbackSourceImportJob(
      data,
      context(() => true)
    );
    expect(outcome).toEqual(putJobBackFirst());
    expect(getResponses).toHaveBeenCalledTimes(1);

    getFeedbackSourceWithMappingsById.mockResolvedValue({
      ...feedbackSource,
      formbricksMappings: feedbackSource.formbricksMappings.map((mapping) => ({
        ...mapping,
        elementId: "el-2",
      })),
    });

    expect(await processFeedbackSourceImportJob(data, context())).toBeUndefined();
    expect(getResponses).toHaveBeenCalledTimes(1);
    expect(mockCacheSet).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: JOB_ID }),
      expect.stringContaining("configuration changed")
    );
  });

  test("a run interrupted after page 1 resumes at page 2 without re-reading page 1", async () => {
    // First run: page 1 lands, then the process is told to stop.
    let stopping = false;
    reconcileFeedbackRecords.mockImplementationOnce(async (records: unknown[]) => {
      stopping = true;
      return { created: records.length, reconciled: 0, superseded: 0, failures: [] };
    });
    expect(
      await processFeedbackSourceImportJob(
        data,
        context(() => stopping)
      )
    ).toEqual(putJobBackFirst());

    // Second run of the same job, on another process.
    getResponses.mockClear();
    const outcome = await processFeedbackSourceImportJob(data, context());

    expect(outcome).toBeUndefined();
    expect(cursorsRead()).toEqual([
      { id: "r49", createdAt: rows[49].createdAt },
      { id: "r99", createdAt: rows[99].createdAt },
    ]);
    // Totals carry over from the first run.
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ successes: 120, failures: 0, skipped: 0 }),
      "Historical feedback import finished"
    );
    expect(store.has(PROGRESS_KEY)).toBe(false);
  });

  test("a retry after a page failed resumes after the last page that landed", async () => {
    reconcileFeedbackRecords
      .mockResolvedValueOnce({ created: 50, reconciled: 0, superseded: 0, failures: [] })
      .mockRejectedValueOnce(new Error("Hub unreachable"));
    await expect(processFeedbackSourceImportJob(data, context())).rejects.toThrow("Hub unreachable");

    getResponses.mockClear();
    await processFeedbackSourceImportJob(data, { ...context(), attempt: 2 });

    expect(cursorsRead()[0]).toEqual({ id: "r49", createdAt: rows[49].createdAt });
  });

  test("a page Hub failed transiently fails the run before it is checkpointed, and the retry imports it again", async () => {
    reconcileFeedbackRecords
      .mockResolvedValueOnce({ created: 50, reconciled: 0, superseded: 0, failures: [] })
      .mockResolvedValueOnce({
        created: 49,
        reconciled: 0,
        superseded: 0,
        failures: [{ index: 3, error: { status: 503, message: "unavailable" } }],
      });
    await expect(processFeedbackSourceImportJob(data, context())).rejects.toThrow(
      FeedbackSourceImportRetryableError
    );

    // The cursor and totals stay at page 1: page 2's counts are not added and the cursor does not move past it.
    expect(JSON.parse(store.get(PROGRESS_KEY)!.value)).toEqual({
      cursor: { id: "r49", createdAt: rows[49].createdAt.toISOString() },
      totals: { successes: 50, failures: 0, skipped: 0 },
    });

    getResponses.mockClear();
    await processFeedbackSourceImportJob(data, { ...context(), attempt: 2 });

    expect(cursorsRead()[0]).toEqual({ id: "r49", createdAt: rows[49].createdAt });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ successes: 120, failures: 0 }),
      "Historical feedback import finished"
    );
  });

  test("a transient failure on the last page keeps the progress, so the import is not reported finished", async () => {
    reconcileFeedbackRecords.mockImplementation(async (records: unknown[]) =>
      records.length < 50
        ? {
            created: records.length - 1,
            reconciled: 0,
            superseded: 0,
            failures: [{ index: 0, error: { status: 0, message: "fetch failed" } }],
          }
        : { created: records.length, reconciled: 0, superseded: 0, failures: [] }
    );

    await expect(processFeedbackSourceImportJob(data, context())).rejects.toThrow(
      FeedbackSourceImportRetryableError
    );

    expect(JSON.parse(store.get(PROGRESS_KEY)!.value).cursor.id).toBe("r99");
    expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), "Historical feedback import finished");
  });

  // The SDK has already retried both in-request; checkpointing past them would mean no attempt ever re-sends them.
  test.each([
    ["a 429 the SDK gave up on", { status: 429, message: "Rate limited" }],
    ["a tenant purge in progress", { status: 409, code: "tenant_write_conflict", message: "Conflict" }],
  ])("a page with %s fails the run before it is checkpointed", async (_label, error) => {
    reconcileFeedbackRecords
      .mockResolvedValueOnce({ created: 50, reconciled: 0, superseded: 0, failures: [] })
      .mockResolvedValueOnce({ created: 49, reconciled: 0, superseded: 0, failures: [{ index: 3, error }] });

    await expect(processFeedbackSourceImportJob(data, context())).rejects.toThrow(
      FeedbackSourceImportRetryableError
    );

    expect(JSON.parse(store.get(PROGRESS_KEY)!.value).cursor.id).toBe("r49");
  });

  test("permanent record failures are counted and the import goes on to finish", async () => {
    reconcileFeedbackRecords.mockImplementation(async (records: unknown[]) => ({
      created: records.length - 1,
      reconciled: 0,
      superseded: 0,
      failures: [{ index: 0, error: { status: 400, message: "invalid record" } }],
    }));

    const outcome = await processFeedbackSourceImportJob(data, context());

    expect(outcome).toBeUndefined();
    expect(getResponses).toHaveBeenCalledTimes(3);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ successes: 117, failures: 3 }),
      "Historical feedback import finished"
    );
    expect(store.has(PROGRESS_KEY)).toBe(false);
  });

  test("starts over when the stored progress is unreadable", async () => {
    store.set(PROGRESS_KEY, { value: JSON.stringify({ cursor: { id: 1 } }) });

    await processFeedbackSourceImportJob(data, context());

    expect(cursorsRead()[0]).toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  test("keeps importing when Redis can't store progress, past its time slice too", async () => {
    // A run that yielded without a stored cursor would start over each time and never finish.
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (now += FEEDBACK_SOURCE_IMPORT_SLICE_MS));
    mockCacheSet.mockResolvedValue({ ok: false, error: { code: ErrorCode.RedisConnectionError } });

    const outcome = await processFeedbackSourceImportJob(data, context());

    expect(outcome).toBeUndefined();
    expect(getResponses).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalled();
  });

  test.each([
    ["the source is gone", () => getFeedbackSourceWithMappingsById.mockResolvedValue(null)],
    ["the survey is gone", () => getSurvey.mockResolvedValue(null)],
    [
      "the survey is in another workspace",
      () => getSurvey.mockResolvedValue({ ...survey, workspaceId: OTHER_WORKSPACE_ID }),
    ],
    [
      "the survey is no longer visible to the whole workspace",
      () => findNotWorkspaceVisibleSurveyIds.mockResolvedValue([SURVEY_ID]),
    ],
    [
      "the source does not import surveys",
      () => getFeedbackSourceWithMappingsById.mockResolvedValue({ ...feedbackSource, type: "csv" }),
    ],
  ])("reads no response when %s", async (_case, arrange) => {
    arrange();

    const outcome = await processFeedbackSourceImportJob(data, context());

    expect(outcome).toBeUndefined();
    expect(getFeedbackSourceWithMappingsById).toHaveBeenCalledWith(FEEDBACK_SOURCE_ID, WORKSPACE_ID);
    expect(getResponses).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });

  test("yields the queue once a slice of time is used up, and the next run continues from there", async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    reconcileFeedbackRecords.mockImplementation(async (records: unknown[]) => {
      now += FEEDBACK_SOURCE_IMPORT_SLICE_MS;
      return { created: records.length, reconciled: 0, superseded: 0, failures: [] };
    });

    const outcome = await processFeedbackSourceImportJob(data, context());

    // Behind the jobs already waiting, so a long import doesn't hold the shared queue's slot.
    expect(outcome).toEqual(putJobBackLater(expect.any(Number) as number));
    expect(getResponses).toHaveBeenCalledTimes(1);

    getResponses.mockClear();
    await processFeedbackSourceImportJob(data, context());
    expect(cursorsRead()[0]).toEqual({ id: "r49", createdAt: rows[49].createdAt });
  });
});
