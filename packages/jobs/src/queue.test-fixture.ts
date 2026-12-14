import type IORedis from "ioredis";
import { afterEach, beforeEach, vi } from "vitest";

const {
  mockCloseRedisConnection,
  mockLoggerError,
  mockLoggerInfo,
  mockQueueAdd,
  mockQueueClose,
  mockQueueOn,
  mockQueueRemoveJobScheduler,
  mockQueueUpsertJobScheduler,
  mockQueueWaitUntilReady,
} = {
  mockCloseRedisConnection: vi.fn(),
  mockLoggerError: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockQueueAdd: vi.fn(),
  mockQueueClose: vi.fn(),
  mockQueueOn: vi.fn(),
  mockQueueRemoveJobScheduler: vi.fn(),
  mockQueueUpsertJobScheduler: vi.fn(),
  mockQueueWaitUntilReady: vi.fn(),
};

export const mockConnection = {
  on: vi.fn(),
  quit: vi.fn().mockResolvedValue(undefined),
  disconnect: vi.fn(),
  status: "ready",
} as unknown as IORedis;

export const responsePipelineJobData = {
  workspaceId: "cm8cmpnjj000108jfdr9dfqe8",
  event: "responseCreated" as const,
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
};

export const surveySchedulingJobData = {
  scope: "global" as const,
};

export const workflowRunJobData = {
  workflowRunId: "cm8cmpnjj000108jfdr9wrun1",
  workflowId: "cm8cmpnjj000108jfdr9wflo1",
  workspaceId: "cm8cmpnjj000108jfdr9wksp1",
};

export const webhookDeliveryJobData = {
  webhookId: "cm8cmpnjj000108jfdr9whk01",
  workspaceId: responsePipelineJobData.workspaceId,
  surveyId: responsePipelineJobData.surveyId,
  event: "responseFinished" as const,
  webhookMessageId: "f".repeat(64),
  response: responsePipelineJobData.response,
  survey: {
    name: "Survey",
    type: "link" as const,
    status: "inProgress" as const,
    createdAt: new Date("2026-04-01T00:00:00.000Z"),
    updatedAt: new Date("2026-04-07T00:00:00.000Z"),
  },
};
export const loggerBoundaryMock = {
  logger: {
    error: mockLoggerError,
    info: mockLoggerInfo,
    warn: vi.fn(),
    debug: vi.fn(),
  },
};

export const connectionBoundaryMock = {
  createProducerConnection: vi.fn(() => mockConnection),
  getRedisUrlFromEnv: vi.fn(() => "redis://localhost:6379"),
  closeRedisConnection: mockCloseRedisConnection.mockResolvedValue(undefined),
};

export const bullmqBoundaryMock = {
  // Every queue instance shares these mocks; `mock.contexts` records the instance each call was made on,
  // which is how a test tells the default queue from the dedicated one (see `queueNamesOf`).
  Queue: vi.fn(function MockQueue(name: string) {
    mockQueueWaitUntilReady.mockResolvedValue(undefined);

    return {
      name,
      add: mockQueueAdd,
      close: mockQueueClose,
      on: mockQueueOn,
      removeJobScheduler: mockQueueRemoveJobScheduler,
      upsertJobScheduler: mockQueueUpsertJobScheduler,
      waitUntilReady: mockQueueWaitUntilReady,
    };
  }),
};

/** The queue each recorded call of a shared queue-method mock was made on, in call order. */
export const queueNamesOf = (mock: { mock: { contexts: unknown[] } }): string[] =>
  mock.mock.contexts.map((context) => (context as { name: string }).name);
export const registerJobTestHooks = () => {
  beforeEach(async () => {
    const { resetJobsQueueFactory } = await import("./queue");
    await resetJobsQueueFactory();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-07T10:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });
};

export {
  mockCloseRedisConnection,
  mockLoggerError,
  mockLoggerInfo,
  mockQueueAdd,
  mockQueueClose,
  mockQueueOn,
  mockQueueRemoveJobScheduler,
  mockQueueUpsertJobScheduler,
  mockQueueWaitUntilReady,
};
