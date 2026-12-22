import { vi } from "vitest";
import { prisma } from "@formbricks/database";

// Ensure that createId always returns "mock-id" for predictability
vi.mock("@paralleldrive/cuid2", () => ({
  createId: vi.fn(() => "mock-id"),
}));

// Mock prisma methods
vi.mock("@formbricks/database", () => ({
  prisma: {
    contactAttribute: {
      findMany: vi.fn(),
    },
    contactAttributeKey: {
      findMany: vi.fn(),
      createManyAndReturn: vi.fn(),
    },
    contact: {
      findMany: vi.fn(),
      createMany: vi.fn(),
    },
    workspace: { findUnique: vi.fn() },
    $transaction: vi.fn((callback: (tx: unknown) => unknown) => callback(prisma)),
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

export const mockDirectory = { id: "directory_123", matchingKey: "email" as const };

export const resetContactMocks = () => {
  vi.clearAllMocks();
  vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue({
    contactDirectory: mockDirectory,
  } as never);
};
