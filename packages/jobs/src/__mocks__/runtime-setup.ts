import type { Job, Queue, Worker, WorkerOptions } from "bullmq";
import { vi } from "vitest";
import {
  type MockRedisConnection,
  type MockWorker,
  asQueue,
  asRedisConnection,
  asWorker,
  createMockLogger,
  createMockQueue,
  createMockRedisConnection,
  createMockWorker,
} from "../../test/boundary-mocks";
import type { createProducerConnection, createWorkerConnection } from "../connection";
import {
  ATTACHMENT_EXPORT_QUEUE_NAME,
  AUTHZED_PROJECTION_QUEUE_NAME,
  AUTHZED_RECONCILIATION_QUEUE_NAME,
  DATA_RETENTION_QUEUE_NAME,
  JOBS_QUEUE_NAME,
  TAXONOMY_CONTEXT_QUEUE_NAME,
  WORKFLOW_RUNS_QUEUE_NAME,
} from "../constants";
import type * as QueueModule from "../queue";

type WorkerProcessor = (
  job: Pick<Job, "id" | "attemptsMade" | "name" | "queueName">,
  token?: string
) => Promise<void>;
type CreateWorker = (queueName: string, processor: WorkerProcessor, options?: WorkerOptions) => Worker;

vi.mock("../connection", () => ({
  createProducerConnection: (config: Parameters<typeof createProducerConnection>[0]) =>
    mockCreateProducerConnection(config),
  createWorkerConnection: (config: Parameters<typeof createWorkerConnection>[0]) =>
    mockCreateWorkerConnection(config),
  closeRedisConnection: (connection: unknown) => mockCloseRedisConnection(connection),
}));

vi.mock("../queue", async () => {
  const actual: TQueueModule = await vi.importActual("../queue");

  return {
    ...actual,
    createJobsQueues: (options: Parameters<TQueueModule["createJobsQueues"]>[0]) =>
      mockCreateJobsQueues(options),
  };
});

vi.mock("bullmq", () => ({
  Queue: vi.fn<typeof Queue>(),
  Worker: function MockWorker(...args: Parameters<CreateWorker>) {
    return mockWorkerConstructor(...args);
  },
}));

export type TQueueModule = typeof QueueModule;

export const mockLogger = createMockLogger();
export const mockProcessJob = vi
  .fn<(job: unknown, handlerOverrides?: unknown) => Promise<void>>()
  .mockResolvedValue(undefined);
export const mockCloseRedisConnection = vi
  .fn<(connection: unknown) => Promise<void>>()
  .mockResolvedValue(undefined);

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: (context: unknown, message?: string): void => {
      mockLogger.error(context, message);
    },
    info: (context: unknown, message?: string): void => {
      mockLogger.info(context, message);
    },
    warn: (context: unknown, message?: string): void => {
      mockLogger.warn(context, message);
    },
    debug: (context: unknown, message?: string): void => {
      mockLogger.debug(context, message);
    },
  },
}));

vi.mock("../processors/registry", () => ({
  processJob: (job: unknown, handlerOverrides?: unknown) => mockProcessJob(job, handlerOverrides),
}));

export let producerConnection = createMockRedisConnection();

export let queueMock = createMockQueue();

export let dedicatedQueueMock = createMockQueue();

export let contextQueueMock = createMockQueue();

export let retentionQueueMock = createMockQueue();

export let reconciliationQueueMock = createMockQueue();

export let workflowRunsQueueMock = createMockQueue();

export let workerConnections: MockRedisConnection[] = [];

export let workerMocks: MockWorker[] = [];

export const mockCreateProducerConnection = vi.fn<typeof createProducerConnection>(() =>
  asRedisConnection(producerConnection)
);

export const mockCreateWorkerConnection = vi.fn<typeof createWorkerConnection>(() => {
  const workerConnection = createMockRedisConnection();
  workerConnections.push(workerConnection);
  return asRedisConnection(workerConnection);
});

export const mockCreateJobsQueues = vi.fn<TQueueModule["createJobsQueues"]>(() => ({
  [JOBS_QUEUE_NAME]: asQueue(queueMock),
  [ATTACHMENT_EXPORT_QUEUE_NAME]: asQueue(createMockQueue()),
  [AUTHZED_PROJECTION_QUEUE_NAME]: asQueue(dedicatedQueueMock),
  [AUTHZED_RECONCILIATION_QUEUE_NAME]: asQueue(reconciliationQueueMock),
  [DATA_RETENTION_QUEUE_NAME]: asQueue(retentionQueueMock),
  [TAXONOMY_CONTEXT_QUEUE_NAME]: asQueue(contextQueueMock),
  [WORKFLOW_RUNS_QUEUE_NAME]: asQueue(workflowRunsQueueMock),
}));

export const mockWorkerConstructor = vi.fn<CreateWorker>(function MockWorker() {
  const worker = createMockWorker();
  workerMocks.push(worker);
  return asWorker(worker);
});

export const resetRuntimeMocks = () => {
  vi.clearAllMocks();
  producerConnection = createMockRedisConnection();
  queueMock = createMockQueue();
  dedicatedQueueMock = createMockQueue();
  contextQueueMock = createMockQueue();
  retentionQueueMock = createMockQueue();
  reconciliationQueueMock = createMockQueue();
  workflowRunsQueueMock = createMockQueue();
  workerConnections = [];
  workerMocks = [];
};
