import { vi } from "vitest";
import type { logger } from "@formbricks/logger";

// Mock logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn<typeof logger.error>(),
    warn: vi.fn<typeof logger.warn>(),
    info: vi.fn<typeof logger.info>(),
    debug: vi.fn<typeof logger.debug>(),
  },
}));
