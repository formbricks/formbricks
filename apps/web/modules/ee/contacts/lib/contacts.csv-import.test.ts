import { mockDirectory, mockWorkspaceId } from "./__mocks__/contacts-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import { createContactsFromCSV } from "./contacts-csv-upload";

describe("Contacts Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
