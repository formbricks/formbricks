import { vi } from "vitest";
import { createMockLogger } from "../../test/boundary-mocks";
import type * as QueueModule from "../queue";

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
