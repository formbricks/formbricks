import { DelayedError, type Job, WaitingError } from "bullmq";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ZodError } from "zod";
import type { logger } from "@formbricks/logger";
import { JOB_NAMES } from "./constants";
import { type JobHandler, type JobPutBack, putJobBackFirst, putJobBackLater } from "./contracts";
import { getBackgroundJobDefinition } from "./definitions";
import type { JobExecutionContext, TResponsePipelineJobData } from "./index";
import { type ProcessJobOptions, getJobProcessor, processJob } from "./processors/registry";
import { ONE_SHOT_JOB_NAMES, recurringJobs } from "./queue";

const { mockDebug, mockError, mockWarn } = vi.hoisted(() => ({
  mockDebug: vi.fn<typeof logger.debug>(),
  mockError: vi.fn<typeof logger.error>(),
  mockWarn: vi.fn<typeof logger.warn>(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: mockError,
    info: vi.fn<typeof logger.info>(),
    warn: mockWarn,
    debug: mockDebug,
  },
}));

describe("@formbricks/jobs processor registry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns registered processors", () => {
    expect(getJobProcessor(JOB_NAMES.testLog)).toBeDefined();
    expect(getJobProcessor(JOB_NAMES.responsePipeline)).toBeDefined();
    expect(getJobProcessor(JOB_NAMES.surveyScheduling)).toBeDefined();
    expect(getJobProcessor(JOB_NAMES.workflowRun)).toBeDefined();
    expect(getJobProcessor(JOB_NAMES.webhookDelivery)).toBeDefined();
    expect(getBackgroundJobDefinition(JOB_NAMES.testLog)).toBeDefined();
  });

  /**
   * Guards the copy-paste slip the declaration table invites: duplicating a descriptor and forgetting to
   * change its name. `recurringJobDefinitions` is keyed by name, so the duplicate would silently collapse
   * the two entries and one job would run the other's handler. Since ENG-2235 an unknown name is dropped
   * with a warning rather than failing loudly, that would be quiet.
   *
   * A *mistyped* name is a different failure and is not caught here — it propagates consistently to both
   * the schedule and the registry, so the job still works while orphaning the old schedule in Redis. The
   * pinned scheduler ids in `queue.test.ts` are what catch that.
   */
  test("every declared job name resolves to a registered processor", () => {
    const declaredNames = [
      ...Object.values(recurringJobs).map((handle) => handle.name),
      ...Object.values(ONE_SHOT_JOB_NAMES),
    ];

    expect(new Set(declaredNames).size).toBe(declaredNames.length);

    for (const jobName of declaredNames) {
      expect(getJobProcessor(jobName), `no processor registered for ${jobName}`).toBeDefined();
    }
  });

  test("dispatches test log jobs", async () => {
    await processJob({
      attemptsMade: 0,
      data: { message: "processor test" },
      id: "job-1",
      name: JOB_NAMES.testLog,
      opts: { attempts: 3 },
      queueName: "background-jobs",
    } as never);

    expect(mockDebug).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        jobId: "job-1",
        jobName: JOB_NAMES.testLog,
      }),
      "processor test"
    );
  });

  test("fails fast for the unimplemented response pipeline processor", async () => {
    await expect(
      processJob({
        attemptsMade: 0,
        data: {
          workspaceId: "cm8cmpnjj000108jfdr9dfqe8",
          event: "responseCreated",
          response: {
            contact: null,
            contactAttributes: null,
            createdAt: new Date("2026-04-07T10:00:00.000Z"),
            data: {},
            displayId: null,
            endingId: null,
            finished: false,
            id: "cm8cmpnjj000108jfdr9dfqe6",
            language: null,
            meta: {},
            singleUseId: null,
            surveyId: "cm8cmpnjj000108jfdr9dfqe7",
            tags: [],
            updatedAt: new Date("2026-04-07T10:00:00.000Z"),
            variables: {},
          },
          surveyId: "cm8cmpnjj000108jfdr9dfqe7",
        },
        id: "job-3",
        name: JOB_NAMES.responsePipeline,
        opts: { attempts: 3 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow("BullMQ response pipeline processor override missing");

    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "cm8cmpnjj000108jfdr9dfqe8",
        jobId: "job-3",
        jobName: JOB_NAMES.responsePipeline,
        surveyId: "cm8cmpnjj000108jfdr9dfqe7",
      }),
      "BullMQ response pipeline processor override is not registered"
    );
  });

  test("fails fast for the unimplemented workflow run processor", async () => {
    await expect(
      processJob({
        attemptsMade: 0,
        data: {
          workflowRunId: "cm8cmpnjj000108jfdr9wrun1",
          workflowId: "cm8cmpnjj000108jfdr9wflo1",
          workspaceId: "cm8cmpnjj000108jfdr9wksp1",
        },
        id: "job-wf",
        name: JOB_NAMES.workflowRun,
        opts: { attempts: 1 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow("BullMQ workflow run processor override missing");

    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowRunId: "cm8cmpnjj000108jfdr9wrun1",
        workflowId: "cm8cmpnjj000108jfdr9wflo1",
        workspaceId: "cm8cmpnjj000108jfdr9wksp1",
        jobId: "job-wf",
        jobName: JOB_NAMES.workflowRun,
      }),
      "BullMQ workflow run processor override is not registered"
    );
  });

  test("registers the historical feedback import job, which fails fast until the app wires its handler", async () => {
    const data = {
      feedbackSourceId: "cm8cmpnjj000108jfdr9fsrc1",
      surveyId: "cm8cmpnjj000108jfdr9srvy1",
      workspaceId: "cm8cmpnjj000108jfdr9wksp1",
    };

    expect(ONE_SHOT_JOB_NAMES.feedbackSourceImport).toBe(JOB_NAMES.feedbackSourceImport);
    await expect(
      processJob({
        attemptsMade: 0,
        data: { ...data, configRevision: "a".repeat(64) },
        id: "job-import",
        name: JOB_NAMES.feedbackSourceImport,
        opts: { attempts: 3 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow("BullMQ feedback source import processor override missing");

    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({ ...data, jobId: "job-import", jobName: JOB_NAMES.feedbackSourceImport }),
      "BullMQ feedback source import processor override is not registered"
    );
  });

  test("rejects a historical feedback import job without all three ids", async () => {
    await expect(
      processJob({
        attemptsMade: 0,
        data: {
          configRevision: "a".repeat(64),
          feedbackSourceId: "cm8cmpnjj000108jfdr9fsrc1",
          surveyId: "cm8cmpnjj000108jfdr9srvy1",
        },
        id: "job-import",
        name: JOB_NAMES.feedbackSourceImport,
        opts: { attempts: 3 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow(ZodError);
  });

  test("fails fast for the unimplemented webhook delivery processor without logging the payload", async () => {
    const webhookDeliveryJobData = {
      webhookId: "cm8cmpnjj000108jfdr9whk01",
      workspaceId: "cm8cmpnjj000108jfdr9wksp1",
      surveyId: "cm8cmpnjj000108jfdr9surv1",
      event: "responseFinished",
      webhookMessageId: "a".repeat(64),
      response: {
        id: "cm8cmpnjj000108jfdr9resp1",
        createdAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
        updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
        surveyId: "cm8cmpnjj000108jfdr9surv1",
        displayId: null,
        contact: null,
        contactAttributes: null,
        finished: true,
        endingId: null,
        data: { q1: "sensitive answer" },
        variables: {},
        ttc: {},
        meta: {},
        notes: [],
        tags: [],
        singleUseId: null,
        language: null,
      },
      survey: {
        name: "Survey",
        type: "link",
        status: "inProgress",
        createdAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
        updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
      },
    };

    await expect(
      processJob({
        attemptsMade: 0,
        data: webhookDeliveryJobData,
        id: "job-whd",
        name: JOB_NAMES.webhookDelivery,
        opts: { attempts: 5 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow("BullMQ webhook delivery processor override missing");

    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "responseFinished",
        responseId: "cm8cmpnjj000108jfdr9resp1",
        surveyId: "cm8cmpnjj000108jfdr9surv1",
        webhookId: "cm8cmpnjj000108jfdr9whk01",
        workspaceId: "cm8cmpnjj000108jfdr9wksp1",
        jobId: "job-whd",
        jobName: JOB_NAMES.webhookDelivery,
      }),
      "BullMQ webhook delivery processor override is not registered"
    );
    // Scalar identifiers only — the response answers must never reach the log line.
    expect(JSON.stringify(mockError.mock.calls)).not.toContain("sensitive answer");
  });

  test("uses registered handler overrides when provided", async () => {
    const overrideHandler = vi.fn<JobHandler<unknown>>().mockResolvedValue(undefined);
    const job = {
      attemptsMade: 0,
      data: {
        workspaceId: "cm8cmpnjj000108jfdr9dfqe8",
        event: "responseCreated",
        response: {
          contact: null,
          contactAttributes: null,
          createdAt: new Date("2026-04-07T10:00:00.000Z"),
          data: {},
          displayId: null,
          endingId: null,
          finished: false,
          id: "cm8cmpnjj000108jfdr9dfqe6",
          language: null,
          meta: {},
          singleUseId: null,
          surveyId: "cm8cmpnjj000108jfdr9dfqe7",
          tags: [],
          updatedAt: new Date("2026-04-07T10:00:00.000Z"),
          variables: {},
        },
        surveyId: "cm8cmpnjj000108jfdr9dfqe7",
      },
      id: "job-override",
      name: JOB_NAMES.responsePipeline,
      opts: { attempts: 5 },
      queueName: "background-jobs",
    } as never;

    await expect(
      processJob(job, {
        handlerOverrides: { [JOB_NAMES.responsePipeline]: overrideHandler },
      })
    ).resolves.toBeUndefined();

    expect(overrideHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "cm8cmpnjj000108jfdr9dfqe8",
        surveyId: "cm8cmpnjj000108jfdr9dfqe7",
      }),
      expect.objectContaining({
        attempt: 1,
        jobId: "job-override",
        jobName: JOB_NAMES.responsePipeline,
        maxAttempts: 5,
        queueName: "background-jobs",
      })
    );
  });

  test("accepts serialized response pipeline payloads from BullMQ", async () => {
    const overrideHandler = vi.fn<JobHandler<unknown>>().mockResolvedValue(undefined);

    await expect(
      processJob(
        {
          attemptsMade: 0,
          data: {
            workspaceId: "cm8cmpnjj000108jfdr9dfqe8",
            event: "responseCreated",
            response: {
              contact: null,
              contactAttributes: null,
              createdAt: "2026-04-07T10:00:00.000Z",
              data: {},
              displayId: null,
              endingId: null,
              finished: false,
              id: "cm8cmpnjj000108jfdr9dfqe6",
              language: null,
              meta: {},
              singleUseId: null,
              surveyId: "cm8cmpnjj000108jfdr9dfqe7",
              tags: [
                {
                  createdAt: "2026-04-07T10:00:00.000Z",
                  id: "cm8cmpnjj000108jfdr9dfqe8",
                  name: "tag-1",
                  updatedAt: "2026-04-07T10:00:00.000Z",
                  workspaceId: "cm8cmpnjj000108jfdr9dfqe9",
                },
              ],
              updatedAt: "2026-04-07T10:00:00.000Z",
              variables: {},
            },
            surveyId: "cm8cmpnjj000108jfdr9dfqe7",
          },
          id: "job-serialized",
          name: JOB_NAMES.responsePipeline,
          opts: { attempts: 3 },
          queueName: "background-jobs",
        } as never,
        {
          handlerOverrides: { [JOB_NAMES.responsePipeline]: overrideHandler },
        }
      )
    ).resolves.toBeUndefined();

    expect(overrideHandler).toHaveBeenCalledTimes(1);

    const firstCall = overrideHandler.mock.calls[0] as
      | [TResponsePipelineJobData, JobExecutionContext]
      | undefined;

    expect(firstCall).toBeDefined();
    if (!firstCall) {
      throw new Error("Expected the response pipeline override handler to be called");
    }

    const [payload, context] = firstCall;
    expect(payload.response.createdAt).toEqual(new Date("2026-04-07T10:00:00.000Z"));
    expect(payload.response.updatedAt).toEqual(new Date("2026-04-07T10:00:00.000Z"));
    expect(payload.response.tags).toEqual([
      expect.objectContaining({
        createdAt: new Date("2026-04-07T10:00:00.000Z"),
        updatedAt: new Date("2026-04-07T10:00:00.000Z"),
      }),
    ]);
    expect(context).toEqual(
      expect.objectContaining({
        jobId: "job-serialized",
      })
    );
  });

  // One factory backs every recurring fallback, so they are covered together.
  test.each([
    [JOB_NAMES.taxonomyContextDelivery, "taxonomy context delivery"],
    [JOB_NAMES.authzedProjectionDelivery, "AuthZed projection delivery"],
    [JOB_NAMES.authzedReconciliationAudit, "AuthZed reconciliation audit"],
    [JOB_NAMES.authzedSurveyAudit, "AuthZed survey audit"],
    [JOB_NAMES.creativeStatsFlush, "creative stats flush"],
    [JOB_NAMES.dataRetentionSweep, "data retention sweep"],
    [JOB_NAMES.deletionCleanupDrain, "deletion cleanup drain"],
    [JOB_NAMES.oauthClientCleanup, "OAuth client cleanup"],
    [JOB_NAMES.surveyArchivePurge, "survey archive purge"],
    [JOB_NAMES.surveyScheduling, "survey scheduling"],
    [JOB_NAMES.workflowRunReconcile, "workflow run reconcile"],
    [JOB_NAMES.workflowRunRetention, "workflow run retention"],
    [JOB_NAMES.workflowScheduleTick, "workflow schedule tick"],
  ])("fails fast for the unimplemented %s processor", async (jobName, label) => {
    await expect(
      processJob({
        attemptsMade: 0,
        data: { scope: "global" },
        id: `job-${jobName}`,
        name: jobName,
        opts: { attempts: 3 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow(`BullMQ ${label} processor override missing`);

    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: `job-${jobName}`,
        jobName,
        scope: "global",
      }),
      `BullMQ ${label} processor override is not registered`
    );
  });

  // ENG-2235: a schedule outliving its code is an operational fact, not a retriable error. Throwing here
  // meant a rollback produced a failure every tick, forever.
  test("logs and drops unknown jobs instead of throwing", async () => {
    await expect(
      processJob({
        attemptsMade: 0,
        data: { some: "payload" },
        id: "job-2",
        name: "unknown.job",
        opts: { attempts: 3 },
        queueName: "background-jobs",
      } as never)
    ).resolves.toBeUndefined();

    expect(mockWarn).toHaveBeenCalledWith(
      { jobId: "job-2", jobName: "unknown.job", queueName: "background-jobs" },
      "Dropping BullMQ job with no registered processor: its schedule outlived the code that handled it"
    );
    // The payload of an unknown job is unvalidated and may hold real data, so it must never be logged.
    expect(mockWarn.mock.calls[0]?.[0]).not.toHaveProperty("some");
    expect(mockError).not.toHaveBeenCalled();
  });

  test("still throws when a known job's payload fails validation", async () => {
    await expect(
      processJob({
        attemptsMade: 0,
        data: { scope: "not-a-valid-scope" },
        id: "job-invalid",
        name: JOB_NAMES.surveyScheduling,
        opts: { attempts: 3 },
        queueName: "background-jobs",
      } as never)
    ).rejects.toThrow(ZodError);

    expect(mockWarn).not.toHaveBeenCalled();
  });

  describe("a handler that puts its job back", () => {
    const putBackJob = () => ({
      attemptsMade: 0,
      data: { message: "put back" },
      id: "job-back",
      name: JOB_NAMES.testLog,
      opts: { attempts: 3 },
      queueName: "background-jobs",
      moveToDelayed: vi.fn<Job["moveToDelayed"]>().mockResolvedValue(undefined),
      moveToWait: vi.fn<Job["moveToWait"]>().mockResolvedValue(0),
    });
    const handlerReturning = (outcome: JobPutBack) => ({
      [JOB_NAMES.testLog]: vi.fn<JobHandler<unknown>>().mockResolvedValue(outcome),
    });

    test("moves it to delayed for its delay with the worker's lock, using up no attempt", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-04T12:00:00.000Z") });
      const job = putBackJob();

      try {
        await expect(
          processJob(job as never, {
            token: "lock-1",
            handlerOverrides: handlerReturning(putJobBackLater(5_000)),
          })
        ).rejects.toBeInstanceOf(DelayedError);
      } finally {
        vi.useRealTimers();
      }

      expect(job.moveToDelayed).toHaveBeenCalledWith(Date.parse("2026-12-04T12:00:05.000Z"), "lock-1");
    });

    test("never moves it into the past for a negative delay", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-04T12:00:00.000Z") });
      const job = putBackJob();

      try {
        await expect(
          processJob(job as never, {
            token: "lock-1",
            handlerOverrides: handlerReturning(putJobBackLater(-1)),
          })
        ).rejects.toBeInstanceOf(DelayedError);
      } finally {
        vi.useRealTimers();
      }

      expect(job.moveToDelayed).toHaveBeenCalledWith(Date.parse("2026-12-04T12:00:00.000Z"), "lock-1");
    });

    test("moves it back to the front of the line", async () => {
      const job = putBackJob();
      const onHandOver = vi.fn<NonNullable<ProcessJobOptions["onHandOver"]>>();

      await expect(
        processJob(job as never, {
          token: "lock-1",
          onHandOver,
          handlerOverrides: handlerReturning(putJobBackFirst()),
        })
      ).rejects.toBeInstanceOf(WaitingError);

      expect(job.moveToWait).toHaveBeenCalledWith("lock-1");
      expect(onHandOver).not.toHaveBeenCalled();
    });

    test("hands over first while the process is stopping, so this process takes no further job", async () => {
      const job = putBackJob();
      const order: string[] = [];
      const onHandOver = vi.fn<NonNullable<ProcessJobOptions["onHandOver"]>>(() => {
        order.push("handOver");
        return Promise.resolve();
      });
      job.moveToWait.mockImplementation(() => {
        order.push("moveToWait");
        return Promise.resolve(0);
      });

      await expect(
        processJob(job as never, {
          token: "lock-1",
          isStopping: () => true,
          onHandOver,
          handlerOverrides: handlerReturning(putJobBackFirst()),
        })
      ).rejects.toBeInstanceOf(WaitingError);

      expect(order).toEqual(["handOver", "moveToWait"]);
    });

    test("fails without moving it when there is no lock token to move it with", async () => {
      const job = putBackJob();

      await expect(
        processJob(job as never, { handlerOverrides: handlerReturning(putJobBackFirst()) })
      ).rejects.toThrow("Job job-back cannot be put back without its lock token");

      expect(job.moveToWait).not.toHaveBeenCalled();
    });

    test("passes the process's stopping signal to the handler", async () => {
      const handler = vi.fn<(data: unknown, context: JobExecutionContext) => Promise<void>>();
      handler.mockResolvedValue(undefined);

      await processJob(putBackJob() as never, {
        isStopping: () => true,
        handlerOverrides: { [JOB_NAMES.testLog]: handler },
      });

      expect(handler.mock.calls[0]?.[1].isStopping?.()).toBe(true);
    });
  });
});
