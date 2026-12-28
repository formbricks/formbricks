import { mockContactId, mockPrismaContact, mockSurveyId, mockWorkspaceId } from "./__mocks__/contacts-setup";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { deleteResponsesInTransaction } from "@/lib/response/delete-responses";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import {
  CONTACT_DELETE_RESPONSE_BATCH_SIZE,
  ContactInSharedDirectoryError,
  deleteContactInWorkspace,
} from "./contacts";

describe("Contacts Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
      vi.mocked(deleteResponsesInTransaction).mockImplementation((_tx, where) => {
        const ids = (where.id as { in: string[] }).in;
        return Promise.resolve({
          deleted: ids.length,
          deletedIds: ids,
          bySurvey: [{ surveyId: mockSurveyId, responseIds: ids, fileUrls: [`/storage/${ids[0]}.png`] }],
        });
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
      vi.mocked(enqueueResponsesDeletionCleanups).mockImplementation(() => {
        order.push("enqueue");
        return Promise.resolve({ drainNowIds: ["cleanup-1"] });
      });
      mockedPrisma(prisma).contact.deleteMany.mockImplementation(() => {
        order.push("deleteContact");
        return Promise.resolve({ count: 1 });
      });
      vi.mocked(prisma.$transaction).mockImplementationOnce((async (run: (tx: unknown) => unknown) => {
        const result = await run(prisma);
        order.push("commit");
        return result;
      }) as never);
      vi.mocked(drainDeletionCleanups).mockImplementation(() => {
        order.push("drain");
        return Promise.resolve({ done: 1, again: 0, failed: 0 });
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
});
