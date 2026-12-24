import { vi } from "vitest";
import { getSurvey } from "@/lib/survey/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";

vi.mock("@formbricks/database", () => ({
  prisma: {
    contact: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    contactAttribute: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    contactAttributeKey: {
      findMany: vi.fn(),
      createMany: vi.fn(),
    },
    survey: {
      findFirst: vi.fn(),
    },
    response: {
      findMany: vi.fn(),
    },
    workspace: {
      findUniqueOrThrow: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    // The transaction runs on the same mocked client.
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) =>
      run((await import("@formbricks/database")).prisma)
    ),
  },
}));

// CSV writes run per chunk under the workspace's lock (`withWorkspaceDirectory`). Here they run on the
// mocked client, in the directory the import was given; the lock itself is covered by integration tests.
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  withWorkspaceDirectory: vi.fn(
    async (
      _workspaceId: string,
      write: (tx: unknown, directory: unknown) => Promise<unknown>,
      options?: { expectedDirectoryId?: string }
    ) =>
      write((await import("@formbricks/database")).prisma, {
        id: options?.expectedDirectoryId ?? "directory-123",
        matchingKey: "email",
      })
  ),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));

vi.mock("@/lib/response/delete-responses", () => ({
  deleteResponsesInTransaction: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponsesDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn(),
}));

// A workspace's contact directory here is `dir-<workspaceId>`; a segment belongs to its directory.
vi.mock("@/modules/ee/contacts/segments/lib/segments", async () => {
  const { ResourceNotFoundError } = await import("@formbricks/types/errors");
  const getSegment = vi.fn<typeof import("../../segments/lib/segments").getSegment>();
  const isSegmentOfWorkspace = async (segment: { directoryId: string | null }, workspaceId: string) =>
    segment.directoryId === `dir-${workspaceId}`;
  return {
    getSegment,
    isSegmentOfWorkspace,
    getSegmentInWorkspace: async (segmentId: string, workspaceId: string) => {
      const segment = await getSegment(segmentId);
      if (!(await isSegmentOfWorkspace(segment, workspaceId))) {
        throw new ResourceNotFoundError("segment", segmentId);
      }
      return segment;
    },
  };
});

vi.mock("@/modules/ee/contacts/segments/lib/filter/prisma-query", () => ({
  segmentFilterToPrismaQuery: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-survey-link", () => ({
  buildContactSurveyLink: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}));

export const mockWorkspaceId = "workspace-123";
export const mockDirectory = { id: "directory-123", matchingKey: "email" as const };
export const mockContactId = "contact-123";
export const mockSegmentId = "segment-123";
export const mockSurveyId = "survey-123";
export const mockMemberUserId = "member-user-1";
/** An organization `member`: sees workspace-visible surveys and the ones they own, never another's restricted one. */
export const memberActor: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: mockMemberUserId,
};
export const mockPrismaContact = {
  id: mockContactId,
  createdAt: new Date("2024-01-01"),
  updatedAt: new Date("2024-01-02"),
  attributes: [
    {
      value: "john@example.com",
      attributeKey: { key: "email", name: "Email" },
    },
    {
      value: "John Doe",
      attributeKey: { key: "name", name: "Name" },
    },
  ],
};

export const resetContactsMocks = () => {
  // Default: survey lives in the same workspace as the segment so the
  // cross-tenant guard passes. Individual tests override as needed.
  vi.mocked(getSurvey).mockResolvedValue({ workspaceId: mockWorkspaceId } as Awaited<
    ReturnType<typeof getSurvey>
  >);
};
