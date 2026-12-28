import { mockContactId, mockPrismaContact, mockSegmentId, mockWorkspaceId } from "./__mocks__/contacts-setup";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { getSegment } from "@/modules/ee/contacts/segments/lib/segments";
import {
  SEGMENT_CONTACTS_PAGE_SIZE,
  buildContactWhereClause,
  buildDirectoryContactWhereClause,
  deleteContactInWorkspace,
  getContactInWorkspace,
  getContactsInSegment,
} from "./contacts";

/** The contacts a workspace sees: every contact of its directory, never `contact.workspaceId`. */
const directoryScope = { directory: { workspaces: { some: { id: mockWorkspaceId } } } };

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

    test("with a cap, reads no more than one contact past it, so an oversized segment is never loaded whole", async () => {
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
      const createdAt = new Date("2026-01-01T00:00:00.000Z");
      // A segment of ten pages: the database answers each page with as many contacts as it was asked for.
      const segmentSize = SEGMENT_CONTACTS_PAGE_SIZE * 10;
      let served = 0;
      mockedPrisma(prisma).contact.findMany.mockImplementation(({ take = 0 }) =>
        Promise.resolve(
          Array.from({ length: Math.min(take, segmentSize - served) }, () => ({
            id: `contact-${served++}`,
            createdAt,
            attributes: [],
          }))
        )
      );
      const cap = SEGMENT_CONTACTS_PAGE_SIZE + 500;

      const result = await getContactsInSegment(mockSegmentId, mockWorkspaceId, cap);

      expect(result).toHaveLength(cap + 1);
      expect(prisma.contact.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.contact.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 501 }));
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
});
