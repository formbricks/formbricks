import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TEvaluateSegmentUserData, TSegmentCreateInput } from "@formbricks/types/segment";
import { type TSegmentWithDirectory } from "../segments";

// Mock dependencies
vi.mock("@formbricks/database", () => ({
  prisma: {
    segment: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
      findFirst: vi.fn(),
    },
    survey: {
      update: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    $transaction: vi.fn((callback: (tx: unknown) => unknown) => callback(prisma)), // Mock transaction to execute the callback
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>();
  const getWorkspaceContactDirectory = vi.fn<typeof actual.getWorkspaceContactDirectory>();
  return {
    ...actual,
    getWorkspaceContactDirectory,
    getWorkspaceContactDirectoryId: async (id: string) =>
      (await getWorkspaceContactDirectory(id))?.id ?? null,
    requireWorkspaceContactDirectory: async (id: string) => {
      const directory = await getWorkspaceContactDirectory(id);
      if (!directory) throw new actual.ContactDirectoryMissingError();
      return directory;
    },
    // A copy is inserted under the workspace's lock; here in the mocked transaction, with the directory
    // `getWorkspaceContactDirectory` answers, refused like the real one when it isn't the expected one.
    // The transaction is the real boundary: a unique clash rejects out of it, so a retry has to open a
    // new one (`segments.create.test.ts` "retries a private upsert once").
    withWorkspaceDirectory: async (
      id: string,
      write: (tx: unknown, directory: unknown) => Promise<unknown>,
      options?: { expectedDirectoryId?: string }
    ) => {
      const directory = await getWorkspaceContactDirectory(id);
      if (!directory || (options?.expectedDirectoryId && directory.id !== options.expectedDirectoryId)) {
        throw new actual.ContactDirectoryMissingError();
      }
      const { prisma: mockPrisma } = await import("@formbricks/database");
      return mockPrisma.$transaction((tx) => write(tx, directory));
    },
    lockWorkspaceDirectory: async (_tx: unknown, id: string) => getWorkspaceContactDirectory(id),
  };
});

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(() => true), // Assume validation passes
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
  },
}));

// Helper data
export const workspaceId = "workspace-id-mock";
export const directoryId = "directory-id-mock";
export const segmentId = "test-segment-id";
export const surveyId = "test-survey-id";

export const mockSegmentPrisma = {
  id: segmentId,
  createdAt: new Date(),
  updatedAt: new Date(),
  title: "Test Segment",
  description: "This is a test segment",
  workspaceId,
  directoryId,
  filters: [],
  isPrivate: false,
  surveys: [{ id: surveyId, name: "Test Survey", status: "inProgress" }],
};

export const mockSegment: TSegmentWithDirectory = {
  ...mockSegmentPrisma,
  surveys: [surveyId],
  activeSurveys: [{ id: surveyId, name: "Test Survey" }],
  inactiveSurveys: [],
};

export const mockSegmentCreateInput = {
  workspaceId,
  title: "New Segment",
  isPrivate: false,
  filters: [],
} as unknown as TSegmentCreateInput;

export const userId = "user-123";

export const userData = {
  userId,
  attributes: { email: "test@example.com", plan: "premium", age: 30 },
  deviceType: "desktop" as const,
} as unknown as TEvaluateSegmentUserData;
