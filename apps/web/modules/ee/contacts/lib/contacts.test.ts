import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError, ValidationError } from "@formbricks/types/errors";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { deleteResponsesInTransaction } from "@/lib/response/delete-responses";
import { getSurvey } from "@/lib/survey/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { buildContactSurveyLink } from "@/modules/ee/contacts/lib/contact-survey-link";
import {
  SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE,
  SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE,
} from "@/modules/ee/contacts/lib/personal-link-errors";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { getSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import {
  CONTACT_DELETE_RESPONSE_BATCH_SIZE,
  ContactInSharedDirectoryError,
  SEGMENT_CONTACTS_PAGE_SIZE,
  buildContactWhereClause,
  buildDirectoryContactWhereClause,
  deleteContactInWorkspace,
  generatePersonalLinks,
  getContactInWorkspace,
  getContactsInSegment,
} from "./contacts";
import { createContactsFromCSV } from "./contacts-csv-upload";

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
  const getSegment = vi.fn<typeof import("../segments/lib/segments").getSegment>();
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

const mockWorkspaceId = "workspace-123";
const mockDirectory = { id: "directory-123", matchingKey: "email" as const };
const mockContactId = "contact-123";
const mockSegmentId = "segment-123";
const mockSurveyId = "survey-123";
const mockMemberUserId = "member-user-1";
/** An organization `member`: sees workspace-visible surveys and the ones they own, never another's restricted one. */
const memberActor: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: mockMemberUserId,
};
const adminActor: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: true,
  kind: "user",
  userId: "owner-user-1",
};
/** The contacts a workspace sees: every contact of its directory, never `contact.workspaceId`. */
const directoryScope = { directory: { workspaces: { some: { id: mockWorkspaceId } } } };
const mockPrismaContact = {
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

describe("Contacts Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("buildContactWhereClause", () => {
    test("scopes to the workspace's contact directory when no search is provided", () => {
      const result = buildContactWhereClause(mockWorkspaceId);
      expect(result).toEqual(directoryScope);
    });

    test("returns where clause with search filters when search is provided", () => {
      const searchTerm = "john";
      const result = buildContactWhereClause(mockWorkspaceId, searchTerm);

      expect(result).toEqual({
        ...directoryScope,
        OR: [
          {
            attributes: {
              some: {
                value: {
                  contains: searchTerm,
                  mode: "insensitive",
                },
              },
            },
          },
          {
            id: {
              contains: searchTerm,
              mode: "insensitive",
            },
          },
        ],
      });
    });

    test("handles empty search string same as no search", () => {
      const result = buildContactWhereClause(mockWorkspaceId, "");
      expect(result).toEqual(directoryScope);
    });
  });

  describe("buildDirectoryContactWhereClause", () => {
    test("scopes to the directory, and searches exactly like the workspace clause", () => {
      expect(buildDirectoryContactWhereClause("cldir0000000000000000000")).toEqual({
        directoryId: "cldir0000000000000000000",
      });
      const { OR } = buildContactWhereClause(mockWorkspaceId, "john");
      expect(buildDirectoryContactWhereClause("cldir0000000000000000000", "john")).toEqual({
        directoryId: "cldir0000000000000000000",
        OR,
      });
    });
  });

  describe("getContactsInSegment", () => {
    test("returns contacts in segment with attributes", async () => {
      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      const mockContactsInSegment = [
        {
          id: mockContactId,
          attributes: [
            {
              attributeKey: { key: "email" },
              value: "john@example.com",
            },
          ],
        },
      ];

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockContactsInSegment
      );

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId);

      expect(result).toEqual([
        {
          contactId: mockContactId,
          attributes: {
            email: "john@example.com",
          },
        },
      ]);
    });

    test("reads a large segment in pages, each after the last row of the one before", async () => {
      const whereClause = { workspaceId: mockWorkspaceId };
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      });
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      const lastCreatedAt = new Date("2026-01-01T00:00:00.000Z");
      const fullPage = Array.from({ length: SEGMENT_CONTACTS_PAGE_SIZE }, (_, i) => ({
        id: `contact-${i}`,
        createdAt: lastCreatedAt,
        attributes: [],
      }));
      const lastPage = [{ id: "contact-last", createdAt: lastCreatedAt, attributes: [] }];
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce(fullPage)
        .mockResolvedValueOnce(lastPage);

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId);

      const orderBy = [{ createdAt: "desc" }, { id: "desc" }];
      expect(result).toHaveLength(SEGMENT_CONTACTS_PAGE_SIZE + 1);
      expect(prisma.contact.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.contact.findMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ where: whereClause, orderBy, take: SEGMENT_CONTACTS_PAGE_SIZE })
      );
      expect(prisma.contact.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: {
            AND: [
              whereClause,
              {
                OR: [
                  { createdAt: { lt: lastCreatedAt } },
                  { createdAt: lastCreatedAt, id: { lt: `contact-${SEGMENT_CONTACTS_PAGE_SIZE - 1}` } },
                ],
              },
            ],
          },
          orderBy,
          take: SEGMENT_CONTACTS_PAGE_SIZE,
        })
      );
    });

    test("returns null when segment is not found", async () => {
      vi.mocked(getSegment).mockResolvedValue(null as unknown as Awaited<ReturnType<typeof getSegment>>);

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId);

      expect(result).toBeNull();
    });

    test("returns null when segmentFilterToPrismaQuery fails", async () => {
      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: false,
        error: "Filter error",
      });

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId);

      expect(result).toBeNull();
    });

    test("returns null on database error", async () => {
      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany).mockRejectedValue(new Error("DB Error"));

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId);

      expect(result).toBeNull();
    });

    test("handles contacts with multiple attributes", async () => {
      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      const mockContactsInSegment = [
        {
          id: "contact-1",
          attributes: [
            { attributeKey: { key: "userId" }, value: "user-1" },
            { attributeKey: { key: "email" }, value: "user1@example.com" },
            { attributeKey: { key: "firstName" }, value: "John" },
            { attributeKey: { key: "lastName" }, value: "Doe" },
          ],
        },
      ];

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockContactsInSegment
      );

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId);

      expect(result).toEqual([
        {
          contactId: "contact-1",
          attributes: {
            userId: "user-1",
            email: "user1@example.com",
            firstName: "John",
            lastName: "Doe",
          },
        },
      ]);
    });
  });

  // ENG-2290: the contact detail page authorizes the workspace in the URL and must not be able to
  // load a contact of another directory with it.
  describe("getContactInWorkspace", () => {
    test("returns the contact when it is in the workspace's directory", async () => {
      vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue({
        ...mockPrismaContact,
        workspaceId: "workspace-origin",
      });

      const result = await getContactInWorkspace(mockContactId, mockWorkspaceId);

      // The origin workspace is reported as it is.
      expect(result).toEqual({ ...mockPrismaContact, workspaceId: "workspace-origin" });
      expect(prisma.contact.findFirst).toHaveBeenCalledWith({
        where: { id: mockContactId, ...directoryScope },
        select: expect.any(Object),
      });
    });

    test("reports the caller's workspace when the contact's origin workspace is gone", async () => {
      vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue({
        ...mockPrismaContact,
        workspaceId: null,
      });

      const result = await getContactInWorkspace(mockContactId, mockWorkspaceId);

      expect(result?.workspaceId).toBe(mockWorkspaceId);
    });

    test("returns null for a contact of another directory", async () => {
      // The scoped where clause is what makes this null: Prisma finds no row for the pair.
      vi.mocked(prisma.contact.findFirst).mockResolvedValue(null);

      const result = await getContactInWorkspace(mockContactId, "workspace-attacker");

      expect(result).toBeNull();
      expect(prisma.contact.findFirst).toHaveBeenCalledWith({
        where: { id: mockContactId, directory: { workspaces: { some: { id: "workspace-attacker" } } } },
        select: expect.any(Object),
      });
      expect(prisma.contact.findUnique).not.toHaveBeenCalled();
    });

    test("does not delete a contact deleted while it waited for the lock", async () => {
      vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue({
        id: mockContactId,
      });
      // The row lock finds nothing: a concurrent delete won. That is a 404, not the shared-directory 409.
      vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);

      await expect(deleteContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(
        ResourceNotFoundError
      );
      expect(prisma.response.findMany).not.toHaveBeenCalled();
      expect(prisma.contact.deleteMany).not.toHaveBeenCalled();
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB Error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.contact.findFirst).mockRejectedValue(prismaError);

      await expect(getContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(DatabaseError);
    });

    test("re-throws non-Prisma errors", async () => {
      const error = new Error("Unknown error");
      vi.mocked(prisma.contact.findFirst).mockRejectedValue(error);

      await expect(getContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(error);
    });
  });

  // Decision 9: deleting a contact also deletes its responses and displays, so it is refused while
  // another workspace uses the contact's directory.
  describe("deleteContactInWorkspace", () => {
    // The share check is part of the delete: a directory every workspace of which is the caller's, and
    // no response, display or survey invite in another workspace's survey.
    const otherWorkspace = { survey: { workspaceId: { not: mockWorkspaceId } } };
    const deletableWhere = {
      id: mockContactId,
      directory: {
        workspaces: { some: { id: mockWorkspaceId }, every: { id: mockWorkspaceId } },
      },
      responses: { none: otherWorkspace },
      displays: { none: otherWorkspace },
      surveyInvites: { none: otherWorkspace },
    };
    const responseRows = (count: number, offset = 0) =>
      Array.from({ length: count }, (_, index) => ({ id: `response-${offset + index}` }));

    beforeEach(() => {
      vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: mockContactId }]);
      vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue({
        id: mockContactId,
      });
      vi.mocked(prisma.contact.findUnique, { partial: true, deep: true }).mockResolvedValue({
        ...mockPrismaContact,
        workspaceId: mockWorkspaceId,
      });
      vi.mocked(prisma.contact.deleteMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue([]);
      vi.mocked(prisma.workspace.findUniqueOrThrow, { partial: true }).mockResolvedValue({
        organizationId: "org-123",
      });
      vi.mocked(deleteResponsesInTransaction).mockImplementation(async (_tx, where) => {
        const ids = (where.id as { in: string[] }).in;
        return {
          deleted: ids.length,
          deletedIds: ids,
          bySurvey: [{ surveyId: mockSurveyId, responseIds: ids, fileUrls: [`/storage/${ids[0]}.png`] }],
        };
      });
      vi.mocked(enqueueResponsesDeletionCleanups).mockResolvedValue({ drainNowIds: ["cleanup-1"] });
      vi.mocked(drainDeletionCleanups).mockResolvedValue({ done: 1, again: 0, failed: 0 });
    });

    test("deletes a contact with no responses and returns it", async () => {
      const result = await deleteContactInWorkspace(mockContactId, mockWorkspaceId);

      expect(result).toEqual({ ...mockPrismaContact, workspaceId: mockWorkspaceId });
      // The returned contact is read after the row lock, so a write that held it is in what it returns.
      expect(vi.mocked(prisma.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.contact.findUnique).mock.invocationCallOrder[0]
      );
      expect(prisma.contact.deleteMany).toHaveBeenCalledWith({ where: deletableWhere });
      expect(deleteResponsesInTransaction).not.toHaveBeenCalled();
      expect(enqueueResponsesDeletionCleanups).not.toHaveBeenCalled();
      expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: [] });
    });

    test("deletes the contact's responses through the helper, marks their email audit and queues their cleanups", async () => {
      vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        responseRows(2)
      );
      const order: string[] = [];
      vi.mocked(enqueueResponsesDeletionCleanups).mockImplementation(async () => {
        order.push("enqueue");
        return { drainNowIds: ["cleanup-1"] };
      });
      vi.mocked(prisma.contact.deleteMany).mockImplementation((async () => {
        order.push("deleteContact");
        return { count: 1 };
      }) as never);
      vi.mocked(prisma.$transaction).mockImplementationOnce((async (run: (tx: unknown) => unknown) => {
        const result = await run(prisma);
        order.push("commit");
        return result;
      }) as never);
      vi.mocked(drainDeletionCleanups).mockImplementation(async () => {
        order.push("drain");
        return { done: 1, again: 0, failed: 0 };
      });

      await deleteContactInWorkspace(mockContactId, mockWorkspaceId);

      // Only this workspace's responses of the contact, at most a batch.
      expect(prisma.response.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { contactId: mockContactId, survey: { workspaceId: mockWorkspaceId } },
          take: CONTACT_DELETE_RESPONSE_BATCH_SIZE,
        })
      );
      expect(deleteResponsesInTransaction).toHaveBeenCalledWith(prisma, {
        contactId: mockContactId,
        id: { in: ["response-0", "response-1"] },
        survey: { workspaceId: mockWorkspaceId },
      });
      expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith(
        { responseIds: ["response-0", "response-1"] },
        prisma
      );
      expect(enqueueResponsesDeletionCleanups).toHaveBeenCalledWith(prisma, {
        organizationId: "org-123",
        workspaceId: mockWorkspaceId,
        surveys: [
          {
            surveyId: mockSurveyId,
            responseIds: ["response-0", "response-1"],
            fileUrls: ["/storage/response-0.png"],
          },
        ],
      });
      expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cleanup-1"] });
      // Queued inside the transaction, drained once it has committed.
      expect(order).toEqual(["enqueue", "deleteContact", "commit", "drain"]);
    });

    test("deletes a contact with many responses a batch per transaction", async () => {
      vi.mocked(prisma.response.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce(responseRows(CONTACT_DELETE_RESPONSE_BATCH_SIZE))
        .mockResolvedValueOnce(
          responseRows(CONTACT_DELETE_RESPONSE_BATCH_SIZE, CONTACT_DELETE_RESPONSE_BATCH_SIZE)
        )
        .mockResolvedValueOnce(responseRows(3, 2 * CONTACT_DELETE_RESPONSE_BATCH_SIZE));

      await deleteContactInWorkspace(mockContactId, mockWorkspaceId);

      expect(prisma.$transaction).toHaveBeenCalledTimes(3);
      expect(deleteResponsesInTransaction).toHaveBeenCalledTimes(3);
      expect(requestEmailAuditErasureRequired).toHaveBeenCalledTimes(3);
      expect(enqueueResponsesDeletionCleanups).toHaveBeenCalledTimes(3);
      // Every batch drains its own cleanups after its commit; the contact row goes in the last one.
      expect(drainDeletionCleanups).toHaveBeenCalledTimes(3);
      expect(prisma.contact.deleteMany).toHaveBeenCalledTimes(1);
      // The share check runs again before every batch.
      expect(prisma.contact.findFirst).toHaveBeenCalledWith({ where: deletableWhere, select: { id: true } });
      expect(prisma.contact.findFirst).toHaveBeenCalledTimes(4);
    });

    test("keeps the contact deleted when draining its cleanups fails", async () => {
      vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        responseRows(1)
      );
      vi.mocked(drainDeletionCleanups).mockRejectedValueOnce(new Error("storage down"));

      await expect(deleteContactInWorkspace(mockContactId, mockWorkspaceId)).resolves.toEqual({
        ...mockPrismaContact,
        workspaceId: mockWorkspaceId,
      });
    });

    test("refuses a contact of a shared directory without deleting any response", async () => {
      // The initial read finds the contact in the directory; the in-transaction share check does not.
      vi.mocked(prisma.contact.findFirst, { partial: true, deep: true })
        .mockResolvedValueOnce({ ...mockPrismaContact, workspaceId: mockWorkspaceId })
        .mockResolvedValueOnce(null);

      await expect(deleteContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(
        ContactInSharedDirectoryError
      );
      expect(prisma.response.findMany).not.toHaveBeenCalled();
      expect(deleteResponsesInTransaction).not.toHaveBeenCalled();
      expect(enqueueResponsesDeletionCleanups).not.toHaveBeenCalled();
      expect(prisma.contact.deleteMany).not.toHaveBeenCalled();
    });

    test("refuses when the contact delete itself matches nothing", async () => {
      vi.mocked(prisma.contact.deleteMany).mockResolvedValue({ count: 0 });

      await expect(deleteContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(
        ContactInSharedDirectoryError
      );
    });

    test("drains the cleanups of a batch that committed before the contact delete was refused", async () => {
      vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        responseRows(2)
      );
      vi.mocked(prisma.contact.deleteMany).mockResolvedValue({ count: 0 });

      await expect(deleteContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(
        ContactInSharedDirectoryError
      );
      expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cleanup-1"] });
    });

    test("does not delete a contact of another directory", async () => {
      vi.mocked(prisma.contact.findFirst).mockResolvedValue(null);

      await expect(deleteContactInWorkspace(mockContactId, "workspace-attacker")).rejects.toThrow(
        ResourceNotFoundError
      );
      expect(prisma.contact.findFirst).toHaveBeenCalledWith({
        where: { id: mockContactId, directory: { workspaces: { some: { id: "workspace-attacker" } } } },
        select: expect.any(Object),
      });
      expect(prisma.contact.deleteMany).not.toHaveBeenCalled();
      expect(deleteResponsesInTransaction).not.toHaveBeenCalled();
    });

    test("throws DatabaseError on Prisma error", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB Error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });
      vi.mocked(prisma.contact.findFirst).mockRejectedValue(prismaError);

      await expect(deleteContactInWorkspace(mockContactId, mockWorkspaceId)).rejects.toThrow(DatabaseError);
    });
  });

  describe("createContactsFromCSV", () => {
    const csvData = [
      { email: "john@example.com", userId: "user-1", name: "John" },
      { email: "jane@example.com", userId: "user-2", name: "Jane" },
    ];

    test("creates new contacts from CSV data", async () => {
      const attributeMap = { email: "email", userId: "userId", name: "name" };
      vi.mocked(prisma.contact.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });

      // email and userId already exist as default keys; only "name" is new
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1", dataType: "string" },
          { key: "userId", id: "key-2", dataType: "string" },
        ])
        .mockResolvedValueOnce([{ key: "name", id: "key-3", dataType: "string" }]);

      const mockCreatedContact = {
        id: "new-contact-1",
        workspaceId: mockWorkspaceId,
        attributes: [{ attributeKey: { key: "email" }, value: "john@example.com" }],
      };
      vi.mocked(prisma.contact.create, { partial: true, deep: true }).mockResolvedValue(mockCreatedContact);

      const result = await createContactsFromCSV(
        csvData,
        mockWorkspaceId,
        mockDirectory,
        "skip",
        attributeMap
      );

      expect(result).toBeDefined();
      expect("contacts" in result).toBe(true);
    });

    test("skips duplicate contacts when duplicateContactsAction is skip", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      const existingContact = {
        id: "existing-1",
        attributes: [{ attributeKey: { key: "email", id: "key-1" }, value: "john@example.com" }],
      };

      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact,
      ]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      // email and userId already exist as default keys; only "name" is new
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1", dataType: "string" },
          { key: "userId", id: "key-2", dataType: "string" },
        ])
        .mockResolvedValueOnce([{ key: "name", id: "key-3", dataType: "string" }]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });

      const result = await createContactsFromCSV(
        csvData,
        mockWorkspaceId,
        mockDirectory,
        "skip",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
    });

    test("updates duplicate contacts when duplicateContactsAction is update", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      const existingContact = {
        id: "existing-1",
        attributes: [
          { attributeKey: { key: "email", id: "key-1" }, value: "john@example.com" },
          { attributeKey: { key: "userId", id: "key-2" }, value: "user-1" },
        ],
      };

      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact,
      ]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1" },
          { key: "userId", id: "key-2" },
        ])
        .mockResolvedValueOnce([{ key: "name", id: "key-3" }]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contact.update, { partial: true, deep: true }).mockResolvedValue(existingContact);

      const result = await createContactsFromCSV(
        csvData,
        mockWorkspaceId,
        mockDirectory,
        "update",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
    });

    test("overwrites duplicate contacts when duplicateContactsAction is overwrite", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      const existingContact = {
        id: "existing-1",
        attributes: [
          { attributeKey: { key: "email", id: "key-1" }, value: "john@example.com" },
          { attributeKey: { key: "userId", id: "key-2" }, value: "user-1" },
        ],
      };

      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact,
      ]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1" },
          { key: "userId", id: "key-2" },
        ])
        .mockResolvedValueOnce([{ key: "name", id: "key-3" }]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 2 });
      vi.mocked(prisma.contact.update, { partial: true, deep: true }).mockResolvedValue(existingContact);

      const result = await createContactsFromCSV(
        csvData,
        mockWorkspaceId,
        mockDirectory,
        "overwrite",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
    });

    test("throws ValidationError when email is missing", async () => {
      const invalidCsvData = [{ userId: "user-1", name: "John" }];
      const attributeMap = { userId: "userId", name: "name" };

      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ key: "userid", id: "key-1" }]);

      await expect(
        createContactsFromCSV(
          invalidCsvData as Parameters<typeof createContactsFromCSV>[0],
          mockWorkspaceId,
          mockDirectory,
          "skip",
          attributeMap
        )
      ).rejects.toThrow(ValidationError);
    });

    test("throws ValidationError when CSV creates reserved future default keys", async () => {
      const reservedCsvData = [{ email: "john@example.com", user_id: "user-1" }];
      const attributeMap = { email: "email", user_id: "user_id" };

      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { key: "email", id: "key-1", dataType: "string" },
      ]);

      await expect(
        createContactsFromCSV(
          reservedCsvData as Parameters<typeof createContactsFromCSV>[0],
          mockWorkspaceId,
          mockDirectory,
          "skip",
          attributeMap
        )
      ).rejects.toThrow(ValidationError);
      expect(prisma.contactAttributeKey.createMany).not.toHaveBeenCalled();
    });

    test("throws DatabaseError on Prisma error", async () => {
      const attributeMap = { email: "email" };
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB Error", {
        code: "P2002",
        clientVersion: "5.0.0",
      });

      vi.mocked(prisma.contactAttributeKey.findMany).mockRejectedValueOnce(prismaError);

      await expect(
        createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", attributeMap)
      ).rejects.toThrow(DatabaseError);
    });

    test("creates missing attribute keys", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      // email and userId already exist as default keys; only "name" is new
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1", dataType: "string" },
          { key: "userId", id: "key-2", dataType: "string" },
        ])
        .mockResolvedValueOnce([{ key: "name", id: "key-3", dataType: "string" }]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contact.create).mockResolvedValue({
        id: "new-1",
        workspaceId: mockWorkspaceId,
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.create>>);

      const result = await createContactsFromCSV(
        csvData,
        mockWorkspaceId,
        mockDirectory,
        "skip",
        attributeMap
      );

      expect(prisma.contactAttributeKey.createMany).toHaveBeenCalled();
      expect("contacts" in result).toBe(true);
    });

    test("handles case-insensitive attribute keys", async () => {
      const csvDataWithMixedCase = [{ email: "john@example.com", UserId: "user-1" }];
      const attributeMap = { email: "email", userid: "userId" };

      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);

      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      // Email and UserId already exist (case-insensitive matching via lowercaseToActualKeyMap)
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { key: "email", id: "key-1", dataType: "string" },
        { key: "UserId", id: "key-2", dataType: "string" },
      ]);
      vi.mocked(prisma.contact.create).mockResolvedValue({
        id: "new-1",
        workspaceId: mockWorkspaceId,
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.create>>);

      const result = await createContactsFromCSV(
        csvDataWithMixedCase,
        mockWorkspaceId,
        mockDirectory,
        "skip",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
    });

    test("handles userId conflict in update mode when userId already exists for another contact", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      const csvDataWithUserId = [{ email: "john@example.com", userId: "user-1" }];

      const existingContact = {
        id: "existing-1",
        attributes: [
          { attributeKey: { key: "email", id: "key-1" }, value: "john@example.com" },
          { attributeKey: { key: "userId", id: "key-2" }, value: "old-user-id" },
        ],
      };

      const conflictingUserId = {
        value: "user-1",
        contactId: "other-contact-id",
        attributeKey: { key: "userId" },
      };

      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact,
      ]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([
        conflictingUserId,
      ] as unknown as Awaited<ReturnType<typeof prisma.contactAttribute.findMany>>);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1" },
          { key: "userId", id: "key-2" },
        ])
        .mockResolvedValueOnce([]);

      vi.mocked(prisma.contact.update, { partial: true, deep: true }).mockResolvedValue(existingContact);

      const result = await createContactsFromCSV(
        csvDataWithUserId,
        mockWorkspaceId,
        mockDirectory,
        "update",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
      expect(prisma.contact.update).toHaveBeenCalled();
    });

    test("handles userId conflict in overwrite mode when userId already exists for another contact", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      const csvDataWithUserId = [{ email: "john@example.com", userId: "user-1" }];

      const existingContact = {
        id: "existing-1",
        attributes: [
          { attributeKey: { key: "email", id: "key-1" }, value: "john@example.com" },
          { attributeKey: { key: "userId", id: "key-2" }, value: "old-user-id" },
        ],
      };

      const conflictingUserId = {
        value: "user-1",
        contactId: "other-contact-id",
        attributeKey: { key: "userId" },
      };

      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact,
      ]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([
        conflictingUserId,
      ] as unknown as Awaited<ReturnType<typeof prisma.contactAttribute.findMany>>);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1" },
          { key: "userId", id: "key-2" },
        ])
        .mockResolvedValueOnce([]);

      vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 2 });
      vi.mocked(prisma.contact.update, { partial: true, deep: true }).mockResolvedValue(existingContact);

      const result = await createContactsFromCSV(
        csvDataWithUserId,
        mockWorkspaceId,
        mockDirectory,
        "overwrite",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
      // The old attributes go in the same update that writes the new ones.
      expect(prisma.contact.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { attributes: expect.objectContaining({ deleteMany: {} }) },
        })
      );
    });

    test("handles update without existing userId attribute", async () => {
      const attributeMap = { email: "email", userId: "userId" };
      const csvDataWithUserId = [{ email: "john@example.com", userId: "new-user-1" }];

      const existingContact = {
        id: "existing-1",
        attributes: [{ attributeKey: { key: "email", id: "key-1" }, value: "john@example.com" }],
      };

      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact,
      ]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce([
          { key: "email", id: "key-1" },
          { key: "userId", id: "key-2" },
        ])
        .mockResolvedValueOnce([]);

      vi.mocked(prisma.contact.update, { partial: true, deep: true }).mockResolvedValue(existingContact);

      const result = await createContactsFromCSV(
        csvDataWithUserId,
        mockWorkspaceId,
        mockDirectory,
        "update",
        attributeMap
      );

      expect("contacts" in result).toBe(true);
    });
  });

  describe("createContactsFromCSV in a contact directory", () => {
    const keys = [
      { key: "email", id: "key-email", dataType: "string" as const },
      { key: "userId", id: "key-user", dataType: "string" as const },
    ];
    type TCreatedContact = Awaited<ReturnType<typeof prisma.contact.create>>;
    const existing = (id: string, attributes: Record<string, string>) => ({
      id,
      attributes: Object.entries(attributes).map(([key, value]) => ({
        attributeKey: { key, id: `key-${key}` },
        value,
      })),
    });

    beforeEach(() => {
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValue(keys);
    });

    test("reads contacts, userIds and keys of the directory, oldest contact first", async () => {
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contact.create).mockResolvedValue({
        id: "new-1",
        attributes: [],
      } as unknown as TCreatedContact);

      await createContactsFromCSV([{ email: "a@example.com" }], mockWorkspaceId, mockDirectory, "skip", {});

      expect(prisma.contact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            directoryId: "directory-123",
            attributes: {
              some: {
                attributeKey: { key: "email", directoryId: "directory-123" },
                value: { in: ["a@example.com"] },
              },
            },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      );
      expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { directoryId: "directory-123" } })
      );
      expect(prisma.contact.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ directoryId: "directory-123", workspaceId: mockWorkspaceId }),
        })
      );
    });

    test("creates new keys in the directory, with the workspace as their origin", async () => {
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce(keys)
        .mockResolvedValueOnce([{ key: "plan", id: "key-plan", dataType: "string" as const }]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contact.create).mockResolvedValue({
        id: "new-1",
        attributes: [],
      } as unknown as TCreatedContact);

      await createContactsFromCSV(
        [{ email: "a@example.com", plan: "pro" }],
        mockWorkspaceId,
        mockDirectory,
        "skip",
        {}
      );

      expect(prisma.contactAttributeKey.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            key: "plan",
            directoryId: "directory-123",
            workspaceId: mockWorkspaceId,
          }),
        ],
        skipDuplicates: true,
      });
      expect(prisma.contactAttributeKey.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { directoryId: "directory-123", key: { in: ["plan"] } } })
      );
    });

    test("a row matching several contacts updates the one with the row's userId and counts it", async () => {
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("oldest", { email: "a@example.com", userId: "u-old" }),
        existing("same-user", { email: "a@example.com", userId: "u-1" }),
      ]);
      vi.mocked(prisma.contact.update).mockResolvedValue({
        id: "same-user",
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.update>>);

      const result = await createContactsFromCSV(
        [{ email: "a@example.com", userId: "u-1" }],
        mockWorkspaceId,
        mockDirectory,
        "update",
        {}
      );

      expect(prisma.contact.update).toHaveBeenCalledTimes(1);
      expect(prisma.contact.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "same-user" } })
      );
      expect(result).toEqual(expect.objectContaining({ multiMatchCount: 1 }));
    });

    test("a row matching several contacts with no userId match updates the oldest", async () => {
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("oldest", { email: "a@example.com" }),
        existing("newer", { email: "a@example.com" }),
        existing("single", { email: "b@example.com" }),
      ]);
      vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contact.update).mockResolvedValue({
        id: "oldest",
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.update>>);

      const result = await createContactsFromCSV(
        [{ email: "a@example.com" }, { email: "b@example.com" }],
        mockWorkspaceId,
        mockDirectory,
        "overwrite",
        {}
      );

      const updatedIds = vi.mocked(prisma.contact.update).mock.calls.map(([args]) => args.where.id);
      expect(updatedIds.sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["oldest", "single"]);
      expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalledWith({ where: { contactId: "newer" } });
      expect(result).toEqual(expect.objectContaining({ multiMatchCount: 1 }));
    });

    test("skipped rows are not counted as multi-matches", async () => {
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("oldest", { email: "a@example.com" }),
        existing("newer", { email: "a@example.com" }),
      ]);

      const result = await createContactsFromCSV(
        [{ email: "a@example.com" }],
        mockWorkspaceId,
        mockDirectory,
        "skip",
        {}
      );

      expect(prisma.contact.update).not.toHaveBeenCalled();
      expect(result).toEqual({ contacts: [], multiMatchCount: 0, leftOutCounts: { email: 0, userId: 0 } });
    });

    test("a userId directory matches rows on userId and checks only email against other contacts", async () => {
      const userIdDirectory = { id: "directory-user", matchingKey: "userId" as const };
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("user-contact", { userId: "user-1" }),
      ]);
      vi.mocked(prisma.contact.update).mockResolvedValue({
        id: "user-contact",
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.update>>);

      await createContactsFromCSV(
        [{ userId: "user-1", email: "new@example.com" }],
        mockWorkspaceId,
        userIdDirectory,
        "update",
        {}
      );

      expect(prisma.contact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            attributes: {
              some: {
                attributeKey: { key: "userId", directoryId: "directory-user" },
                value: { in: ["user-1"] },
              },
            },
          }),
        })
      );
      // The userId picks the contact, so only the email can belong to another contact.
      expect(prisma.contactAttribute.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              {
                attributeKey: { key: "email", directoryId: "directory-user" },
                value: { in: ["new@example.com"] },
              },
            ],
          },
        })
      );
      expect(prisma.contact.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "user-contact" } })
      );
    });

    test("a userId directory refuses rows without userId before any read or write", async () => {
      const userIdDirectory = { id: "directory-user", matchingKey: "userId" as const };

      await expect(
        createContactsFromCSV([{ email: "a@example.com" }], mockWorkspaceId, userIdDirectory, "skip", {})
      ).rejects.toThrow("Missing userId field for one or more records");
      expect(prisma.contact.findMany).not.toHaveBeenCalled();
      expect(prisma.contact.create).not.toHaveBeenCalled();
    });
  });

  describe("createContactsFromCSV: the directory's attribute key cap", () => {
    // The directory already holds `existing` keys, email first; the CSV adds `adding` new ones.
    const setup = (existing: number, adding: number) => {
      const existingKeys = [
        { key: "email", id: "key-email", dataType: "string" },
        ...Array.from({ length: existing - 1 }, (_, i) => ({
          key: `old_${i}`,
          id: `key-${i}`,
          dataType: "string",
        })),
      ];
      const newColumns = Object.fromEntries(Array.from({ length: adding }, (_, i) => [`new_${i}`, "x"]));
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany)
        .mockResolvedValueOnce(existingKeys as never)
        .mockResolvedValueOnce(Object.keys(newColumns).map((key) => ({ key, id: `id-${key}` })) as never);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: adding });
      vi.mocked(prisma.contact.create).mockResolvedValue({ id: "new-contact" } as never);
      return [{ email: "ada@example.com", ...newColumns }];
    };

    test(`creates keys up to ${MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT} in the directory`, async () => {
      const csvData = setup(MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT - 5, 5);

      const result = await createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", {});

      expect("contacts" in result).toBe(true);
      expect(prisma.contactAttributeKey.createMany).toHaveBeenCalledTimes(1);
    });

    test("refuses an import that would pass the cap before creating any key, naming the cap", async () => {
      const csvData = setup(MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT - 5, 6);

      await expect(
        createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", {})
      ).rejects.toThrow(
        new ValidationError(
          `Importing these contacts adds 6 attribute keys, past the ${MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT} a contact directory can have`
        )
      );
      expect(prisma.contactAttributeKey.createMany).not.toHaveBeenCalled();
      expect(prisma.contact.create).not.toHaveBeenCalled();
    });

    test("counts nothing against the cap for columns that are existing keys", async () => {
      const csvData = setup(MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT, 0);

      const result = await createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", {});

      expect("contacts" in result).toBe(true);
      expect(prisma.contactAttributeKey.createMany).not.toHaveBeenCalled();
    });
  });

  describe("generatePersonalLinks", () => {
    beforeEach(() => {
      // Default: survey lives in the same workspace as the segment so the
      // cross-tenant guard passes. Individual tests override as needed.
      vi.mocked(getSurvey).mockResolvedValue({ workspaceId: mockWorkspaceId } as Awaited<
        ReturnType<typeof getSurvey>
      >);
    });

    test("generates survey links for contacts in segment", async () => {
      const mockPrismaContactData = [
        {
          id: "contact-1",
          attributes: [
            { value: "john@example.com", attributeKey: { key: "email", name: "Email" } },
            { value: "John", attributeKey: { key: "name", name: "Name" } },
          ],
        },
        {
          id: "contact-2",
          attributes: [
            { value: "jane@example.com", attributeKey: { key: "email", name: "Email" } },
            { value: "Jane", attributeKey: { key: "name", name: "Name" } },
          ],
        },
      ];

      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockPrismaContactData
      );

      vi.mocked(buildContactSurveyLink)
        .mockReturnValueOnce({ ok: true, data: "https://survey.com/c/token1" })
        .mockReturnValueOnce({ ok: true, data: "https://survey.com/c/token2" });

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toHaveLength(2);
      expect(result![0]!.contactId).toBe("contact-1");
      expect(result![0]!.surveyUrl).toBe("https://survey.com/c/token1");
    });

    test("loads the survey once and builds every link from it", async () => {
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      });
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      const segmentContacts = [
        { id: "contact-1", attributes: [] },
        { id: "contact-2", attributes: [] },
        { id: "contact-3", attributes: [] },
      ];
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(segmentContacts);
      vi.mocked(buildContactSurveyLink).mockReturnValue({ ok: true, data: "https://survey.com/c/token" });

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toHaveLength(3);
      expect(getSurvey).toHaveBeenCalledTimes(1);
      const survey = await vi.mocked(getSurvey).mock.results[0].value;
      expect(buildContactSurveyLink).toHaveBeenCalledTimes(3);
      for (const call of vi.mocked(buildContactSurveyLink).mock.calls) {
        expect(call[1]).toBe(survey);
      }
    });

    test("generates survey links with expiration", async () => {
      const mockPrismaContactData = [
        {
          id: "contact-1",
          attributes: [{ value: "john@example.com", attributeKey: { key: "email", name: "Email" } }],
        },
      ];

      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockPrismaContactData
      );
      vi.mocked(buildContactSurveyLink).mockReturnValue({
        ok: true,
        data: "https://survey.com/c/token1",
      });

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor, 7);

      const links = result!;
      expect(links).toHaveLength(1);
      expect(links[0]!.expirationDays).toBe(7);
      expect(buildContactSurveyLink).toHaveBeenCalledWith(
        "contact-1",
        expect.objectContaining({ workspaceId: mockWorkspaceId }),
        7
      );
    });

    test("filters out failed survey link generations", async () => {
      const mockPrismaContactData = [
        {
          id: "contact-1",
          attributes: [{ value: "john@example.com", attributeKey: { key: "email", name: "Email" } }],
        },
        {
          id: "contact-2",
          attributes: [{ value: "jane@example.com", attributeKey: { key: "email", name: "Email" } }],
        },
      ];

      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockPrismaContactData
      );
      vi.mocked(buildContactSurveyLink)
        .mockReturnValueOnce({ ok: true, data: "https://survey.com/c/token1" })
        .mockReturnValueOnce({ ok: false, error: "Failed to generate link" } as unknown as ReturnType<
          typeof buildContactSurveyLink
        >);

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      const links = result!;
      expect(links).toHaveLength(1);
      expect(links[0]!.contactId).toBe("contact-1");
    });

    test("returns null when getContactsInSegment fails", async () => {
      vi.mocked(getSegment).mockResolvedValue(null as unknown as Awaited<ReturnType<typeof getSegment>>);

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toBeNull();
    });

    test("handles empty segment", async () => {
      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true }).mockResolvedValue([]);

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toEqual([]);
    });

    test("logs errors when link generation fails", async () => {
      const mockPrismaContactData = [
        {
          id: "contact-1",
          attributes: [{ value: "john@example.com", attributeKey: { key: "email", name: "Email" } }],
        },
      ];

      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockPrismaContactData
      );
      vi.mocked(buildContactSurveyLink).mockReturnValue({
        ok: false,
        error: "Generation failed",
      } as unknown as ReturnType<typeof buildContactSurveyLink>);

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toHaveLength(0);
    });

    // Decision 24: a shared segment made in another workspace of the survey's directory is the survey's
    // to use, even once that workspace is deleted; its contacts are read in the directory.
    test("generates links for a shared segment another workspace of the directory made", async () => {
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: null,
        directoryId: `dir-${mockWorkspaceId}`,
      });
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: {} },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true }).mockResolvedValue([]);

      await expect(generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor)).resolves.toEqual([]);
      expect(segmentFilterToPrismaQuery).toHaveBeenCalledWith(
        mockSegmentId,
        [],
        `dir-${mockWorkspaceId}`,
        mockWorkspaceId
      );
    });

    test("throws when the segment belongs to a different workspace than the survey (cross-tenant guard)", async () => {
      // Survey is in workspace A, segment is in workspace B. The caller was only
      // authorized against the survey's workspace, so reading the segment's
      // contacts would leak another workspace's PII. Must reject before any
      // contact is read.
      vi.mocked(getSurvey).mockResolvedValue({ workspaceId: "workspace-A" } as Awaited<
        ReturnType<typeof getSurvey>
      >);
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: "workspace-B",
        directoryId: "dir-workspace-B",
      });

      await expect(generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor)).rejects.toThrow(
        ValidationError
      );
      // Message is a stable error code the client maps to a localized string.
      await expect(generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor)).rejects.toThrow(
        SEGMENT_SURVEY_WORKSPACE_MISMATCH_ERROR_CODE
      );

      // No contacts should have been queried for the foreign segment.
      expect(prisma.contact.findMany).not.toHaveBeenCalled();
      expect(buildContactSurveyLink).not.toHaveBeenCalled();
    });

    describe("survey visibility of the segment's filters (ENG-6870)", () => {
      const restrictedSurveyId = "clrestricted00000000000001";
      const visibleSurveyId = "clvisible000000000000000001";
      const destinationSurveyId = "cldestination000000000001";
      const within = { amount: 30, unit: "days" } as const;

      const completed = (id: string, surveyScope: "any" | "specific", surveyIds: string[] = []) => ({
        id,
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope, surveyIds, within },
      });

      /** Completed any survey, but not two the member can see. */
      const anyScopeFilters = [
        { id: "f1", connector: null, resource: completed("i1", "any") },
        {
          id: "f2",
          connector: "and",
          resource: {
            ...completed("i2", "specific", [visibleSurveyId, destinationSurveyId]),
            qualifier: { operator: "haveNotCompleted" },
          },
        },
      ];
      const specificFilters = [
        { id: "f1", connector: null, resource: completed("i1", "specific", [restrictedSurveyId]) },
      ];

      const segmentWith = (filters: unknown, id = mockSegmentId) =>
        ({ id, filters, workspaceId: mockWorkspaceId, directoryId: `dir-${mockWorkspaceId}` }) as Awaited<
          ReturnType<typeof getSegment>
        >;

      /** Whatever reached the contact query would end up in the CSV. */
      const mockSegmentContacts = () => {
        vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
          ok: true,
          data: { whereClause: { workspaceId: mockWorkspaceId } },
        } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
        vi.mocked(prisma.contact.findMany).mockResolvedValue([
          { id: "contact-restricted-respondent", attributes: [] },
        ] as unknown as Awaited<ReturnType<typeof prisma.contact.findMany>>);
        vi.mocked(buildContactSurveyLink, { partial: true }).mockReturnValue({
          ok: true,
          data: "https://survey.com/c/t",
        });
      };

      /** The clause a member's hidden surveys are found by: restricted and owned by someone else. */
      const memberHiddenSurveyWhere = {
        AND: [
          expect.objectContaining({ OR: expect.arrayContaining([{ visibility: "restricted" }]) }),
          { OR: [{ ownerId: null }, { ownerId: { not: mockMemberUserId } }] },
        ],
      };

      beforeEach(() => {
        mockSegmentContacts();
      });

      test("refuses a member a segment that names a restricted survey they can't see", async () => {
        vi.mocked(getSegment).mockResolvedValue(segmentWith(specificFilters));
        vi.mocked(prisma.survey.findFirst).mockResolvedValue({ id: restrictedSurveyId } as Awaited<
          ReturnType<typeof prisma.survey.findFirst>
        >);

        await expect(generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor)).rejects.toThrow(
          new ValidationError(SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE)
        );

        expect(prisma.survey.findFirst).toHaveBeenCalledWith({
          where: {
            id: { in: [restrictedSurveyId] },
            AND: [memberHiddenSurveyWhere],
          },
          select: { id: true },
        });
        expect(prisma.contact.findMany).not.toHaveBeenCalled();
        expect(buildContactSurveyLink).not.toHaveBeenCalled();
      });

      // `any` scope only reads workspace-visible surveys (see `isWorkspaceVisibleForAnyScope`), so the
      // fatigue-style rule stays usable by a member and names no survey to check.
      test("lets a member use an `any`-scope segment without a visibility lookup", async () => {
        vi.mocked(getSegment).mockResolvedValue(segmentWith(anyScopeFilters));

        const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

        expect(result).toHaveLength(1);
        // The specific ids next to `any` are the only ones checked.
        expect(prisma.survey.findFirst).toHaveBeenCalledOnce();
        expect(prisma.survey.findFirst).toHaveBeenCalledWith({
          where: {
            id: { in: [visibleSurveyId, destinationSurveyId] },
            AND: [memberHiddenSurveyWhere],
          },
          select: { id: true },
        });
      });

      test("follows nested segment filters to the restricted survey they read", async () => {
        const nestedSegmentId = "clnestedsegment00000000001";
        vi.mocked(getSegment).mockImplementation(async (id: string) =>
          id === nestedSegmentId
            ? segmentWith(specificFilters, nestedSegmentId)
            : segmentWith([
                {
                  id: "f1",
                  connector: null,
                  resource: {
                    id: "s1",
                    root: { type: "segment", segmentId: nestedSegmentId },
                    qualifier: { operator: "userIsIn" },
                    value: nestedSegmentId,
                  },
                },
              ])
        );
        vi.mocked(prisma.survey.findFirst).mockResolvedValue({ id: restrictedSurveyId } as Awaited<
          ReturnType<typeof prisma.survey.findFirst>
        >);

        await expect(generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor)).rejects.toThrow(
          SEGMENT_SURVEY_FILTERS_NOT_VISIBLE_ERROR_CODE
        );
        expect(prisma.survey.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ id: { in: [restrictedSurveyId] } }),
          })
        );
        expect(prisma.contact.findMany).not.toHaveBeenCalled();
      });

      test("generates links for an organization owner without a visibility query", async () => {
        vi.mocked(getSegment).mockResolvedValue(segmentWith(specificFilters));

        const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, adminActor);

        expect(result).toHaveLength(1);
        expect(prisma.survey.findFirst).not.toHaveBeenCalled();
      });
    });

    test("returns null when the survey does not exist", async () => {
      vi.mocked(getSurvey).mockResolvedValue(null as Awaited<ReturnType<typeof getSurvey>>);

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toBeNull();
      expect(getSegment).not.toHaveBeenCalled();
    });
  });
});
