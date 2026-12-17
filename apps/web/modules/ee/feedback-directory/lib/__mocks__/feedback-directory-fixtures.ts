import { beforeEach, vi } from "vitest";
import type { PrismaClientKnownRequestError } from "@formbricks/database/prisma";

export const { prisma } = await import("@formbricks/database");
export const { Prisma } = await import("@formbricks/database/prisma");

export type { PrismaClientKnownRequestError } from "@formbricks/database/prisma";
export const { DatabaseError, InvalidInputError, ResourceNotFoundError } =
  await import("@formbricks/types/errors");
export const { reconcileFeedbackDirectoryRelationships } = await import("@/lib/authzed/feedback-directory");
export const {
  createFeedbackDirectory,
  getFeedbackDirectories,
  getFeedbackDirectoriesByWorkspaceId,
  getFeedbackDirectoryAuthContext,
  getFeedbackDirectoryDetails,
  getOrganizationIdFromDirectoryId,
  getWorkspaceFeedbackDirectoryAccess,
  updateFeedbackDirectory,
} = await import("../feedback-directory");

vi.mock("server-only", () => ({}));

vi.mock("@/lib/authzed/feedback-directory", () => ({
  reconcileFeedbackDirectoryRelationships: vi.fn(),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/database", () => {
  const prismaMock = {
    feedbackDirectory: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn().mockResolvedValue({ knowledgeGraphId: "graph-1" }),
      create: vi.fn(),
      update: vi.fn(),
    },
    feedbackDirectoryWorkspace: {
      findMany: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    workspace: {
      count: vi.fn(),
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in.map((id) => ({ id, knowledgeGraphId: "graph-1" }))
      ),
    },
    feedbackSource: {
      count: vi.fn().mockResolvedValue(0),
    },
    $queryRaw: vi.fn().mockResolvedValue([{ id: "organization" }]),
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock)),
  };
  return { prisma: prismaMock };
});

const mockDirectoryId = "clj28r6va000409j3ep7h8xzk";

const mockOrganizationId = "clj28r6va000409j3ep7h8xyz";

const mockWorkspaceId1 = "clj28r6va000409j3ep7h8ab1";

const mockWorkspaceId2 = "clj28r6va000409j3ep7h8ab2";

const mockDirectoryDbRow = {
  id: mockDirectoryId,
  name: "Test Directory",
  isArchived: false,
  _count: { workspaces: 2, feedbackSources: 1 },
};

const mockDirectoryDetailsDbRow = {
  id: mockDirectoryId,
  name: "Test Directory",
  isArchived: false,
  organizationId: mockOrganizationId,
  workspaces: [
    { workspaceId: mockWorkspaceId1, workspace: { name: "Workspace A" } },
    { workspaceId: mockWorkspaceId2, workspace: { name: "Workspace B" } },
  ],
  feedbackSources: [],
};

// Mirrors the real P2003 `meta` produced by Prisma 7 with the @prisma/adapter-pg driver: the
// constraint name is nested under driverAdapterError.cause, not at the top level.
const makeForeignKeyError = (constraintName: string): PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
    code: "P2003",
    clientVersion: "7.8.0",
    meta: {
      modelName: "FeedbackDirectoryWorkspace",
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: {
          kind: "ForeignKeyConstraintViolation",
          originalCode: "23503",
          originalMessage: `update or delete on table "FeedbackDirectoryWorkspace" violates foreign key constraint "${constraintName}"`,
          constraint: { index: constraintName },
        },
      },
    },
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: mockOrganizationId }]);
  vi.mocked(prisma.workspace.findMany, { partial: true, deep: true }).mockImplementation(async (args) => {
    const filter = args?.where?.id;
    const ids = typeof filter === "object" && filter !== null && Array.isArray(filter.in) ? filter.in : [];
    return ids.map((id) => ({ id, knowledgeGraphId: "graph-1" }));
  });
  vi.mocked(prisma.feedbackDirectory.findFirst, { partial: true }).mockResolvedValue({
    knowledgeGraphId: "graph-1",
  });
  vi.mocked(prisma.feedbackDirectory.findUnique, { partial: true, deep: true }).mockResolvedValue(
    mockDirectoryDetailsDbRow
  );
  vi.mocked(reconcileFeedbackDirectoryRelationships).mockResolvedValue({ passes: 1, status: "projected" });
});

export {
  mockDirectoryId,
  mockOrganizationId,
  mockWorkspaceId1,
  mockWorkspaceId2,
  mockDirectoryDbRow,
  mockDirectoryDetailsDbRow,
  makeForeignKeyError,
};
