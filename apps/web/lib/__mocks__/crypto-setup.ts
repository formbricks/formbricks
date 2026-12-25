import { vi } from "vitest";

// Mock the logger
vi.mock("@formbricks/logger", () => ({
  logger: {
    warn: vi.fn(),
  },
}));
