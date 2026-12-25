import type { Job, Queue, QueueOptions } from "bullmq";
import { afterEach, beforeEach, vi } from "vitest";
import {
  asRedisConnection,
  createMockLogger,
  createMockRedisConnection,
  createMockWaitUntilReady,
} from "../test/boundary-mocks";
import type { closeRedisConnection, createProducerConnection, getRedisUrlFromEnv } from "./connection";

type QueueJob = Partial<Pick<Job, "id" | "name" | "queueName">>;

const mockCloseRedisConnection = vi.fn<typeof closeRedisConnection>();
const mockLogger = createMockLogger();
const { error: mockLoggerError, info: mockLoggerInfo } = mockLogger;
const mockQueueAdd = vi.fn<(...args: Parameters<Queue<unknown>["add"]>) => Promise<QueueJob>>();
const mockQueueClose = vi.fn<Queue["close"]>();
const mockQueueOn = vi.fn<Queue["on"]>();
const mockQueueRemoveJobScheduler = vi.fn<Queue["removeJobScheduler"]>();
const mockQueueUpsertJobScheduler =
  vi.fn<(...args: Parameters<Queue<unknown>["upsertJobScheduler"]>) => Promise<QueueJob>>();
const mockQueueWaitUntilReady = createMockWaitUntilReady();

export const mockConnection = asRedisConnection(createMockRedisConnection());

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
  logger: mockLogger,
};

export const connectionBoundaryMock = {
  createProducerConnection: vi.fn<typeof createProducerConnection>(() => mockConnection),
  getRedisUrlFromEnv: vi.fn<typeof getRedisUrlFromEnv>(() => "redis://localhost:6379"),
  closeRedisConnection: mockCloseRedisConnection.mockResolvedValue(undefined),
};

function createQueue(name: string, _options?: QueueOptions) {
  return {
    name,
    add: mockQueueAdd,
    close: mockQueueClose,
    on: mockQueueOn,
    removeJobScheduler: mockQueueRemoveJobScheduler,
    upsertJobScheduler: mockQueueUpsertJobScheduler,
    waitUntilReady: mockQueueWaitUntilReady,
  };
}

export const bullmqBoundaryMock = {
  // Every queue instance shares these mocks; `mock.contexts` records the instance each call was made on,
  // which is how a test tells the default queue from the dedicated one (see `queueNamesOf`).
  Queue: vi.fn<typeof createQueue>(createQueue),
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
