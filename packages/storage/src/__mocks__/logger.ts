import { vi } from "vitest";
import type { logger } from "@formbricks/logger";

const mockLogger = vi.hoisted(() => ({
  debug: vi.fn<typeof logger.debug>(),
  error: vi.fn<typeof logger.error>(),
  info: vi.fn<typeof logger.info>(),
  warn: vi.fn<typeof logger.warn>(),
}));

vi.mock("@formbricks/logger", () => ({ logger: mockLogger }));

export { mockLogger };
