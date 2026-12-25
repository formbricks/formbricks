import { mockDirectory, resetContactMocks } from "./__mocks__/contact-setup";
import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { upsertBulkContacts } from "@/modules/ee/contacts/api/v2/management/contacts/bulk/lib/contact";

describe("upsertBulkContacts", () => {
  const mockWorkspaceId = "workspace_123";

  beforeEach(resetContactMocks);

  test.each([
    ["userId", "x".repeat(501), "userId must be at most 500 characters for contact at index 1"],
    ["bad key", "value", "Invalid attribute key(s): bad key"],
    ["score", "high", 'Attribute "score" is typed as "number" but received invalid values: high'],
  ])("refuses the entire batch and identifies the problem with %s", async (key, value, issue) => {
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);
    vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
    vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
      { id: "email", key: "email", name: "Email", dataType: "string" },
      { id: "score", key: "score", name: "Score", dataType: "number" },
    ]);
    const email = (address: string) => ({ attributeKey: { key: "email", name: "Email" }, value: address });
    const result = await upsertBulkContacts(
      [
        { attributes: [email("first@example.com")] },
        { attributes: [email("second@example.com"), { attributeKey: { key, name: key }, value }] },
      ],
      mockWorkspaceId,
      mockDirectory
    );

    assert.isFalse(result.ok);
    expect(result.error).toMatchObject({
      type: "bad_request",
      details: [{ issue: expect.stringContaining(issue) }],
    });
    expect(prisma.contact.createMany).not.toHaveBeenCalled();
  });

  test("should return bad request when payload creates reserved future default keys", async () => {
    const mockContacts = [
      {
        attributes: [
          { attributeKey: { key: "email", name: "Email" }, value: "john@example.com" },
          { attributeKey: { key: "user_id", name: "User Id" }, value: "user-123" },
        ],
      },
    ];

    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);
    vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
    vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
      { id: "attr-key-email", key: "email", workspaceId: mockWorkspaceId, name: "Email" },
    ]);

    const result = await upsertBulkContacts(mockContacts, mockWorkspaceId, mockDirectory);
    expect(prisma.contact.createMany).not.toHaveBeenCalled();
    assert.isFalse(result.ok);
    expect(result.error).toStrictEqual({
      type: "bad_request",
      details: [
        {
          field: "attributes",
          issue:
            "Reserved attribute key(s): user_id. These keys are reserved for the v5.1 safe-identifier default attribute migration and cannot be created as custom attributes.",
        },
      ],
    });
  });

  test("should update attribute key names when they change", async () => {
    // Mock data: a contact with an attribute that has a new name for an existing key
    const mockContacts = [
      {
        attributes: [
          { attributeKey: { key: "email", name: "Email" }, value: "john@example.com" },
          { attributeKey: { key: "name", name: "Full Name" }, value: "John Doe" }, // Changed name from "Name" to "Full Name"
        ],
      },
    ];

    // Mock: no existing userIds conflict
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);

    // Mock: attribute keys exist but with different names
    const mockAttributeKeys = [
      { id: "attr-key-email", key: "email", workspaceId: mockWorkspaceId, name: "Email" },
      { id: "attr-key-name", key: "name", workspaceId: mockWorkspaceId, name: "Name" }, // Original name
    ];
    vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
      mockAttributeKeys
    );

    // Mock: an existing contact
    vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([
      {
        id: "existing-contact-id",
        attributes: [
          {
            id: "existing-email-attr",
            attributeKey: { key: "email", name: "Email" },
            value: "john@example.com",
            createdAt: new Date("2023-01-01"),
          },
          {
            id: "existing-name-attr",
            attributeKey: { key: "name", name: "Name" },
            value: "John Doe",
            createdAt: new Date("2023-01-01"),
          },
        ],
      },
    ] as unknown as Awaited<ReturnType<typeof prisma.contact.findMany>>);

    // Mock the transaction
    // The reads run in the transaction, under its locks; this test's client serves them from the mocks.
    const mockTransaction = {
      contactAttribute: prisma.contactAttribute,
      contactAttributeKey: prisma.contactAttributeKey,
      workspace: {
        findUnique: vi.fn(() =>
          Promise.resolve({ contactDirectory: { id: "directory_123", matchingKey: "email" } })
        ),
      },
      contact: {
        findMany: prisma.contact.findMany,
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      $executeRaw: vi.fn().mockResolvedValue({ count: 0 }),
      $queryRaw: vi.fn().mockResolvedValue([{ id: "attr-key-name", key: "name", name: "Full Name" }]),
    };

    vi.mocked(prisma.$transaction).mockImplementationOnce((callback) => {
      return callback(mockTransaction as unknown as Parameters<typeof callback>[0]);
    });

    // Execute the function
    const result = await upsertBulkContacts(mockContacts, mockWorkspaceId, mockDirectory);

    if (!result.ok) throw new Error("Expected result.ok to be true");
    expect(result.data).toEqual({ contactIdxWithConflictingUserIds: [] });

    // Verify that the raw SQL query was executed for updating attribute keys
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ id: "attr-key-name", key: "name", name: "Full Name" }]);
  });
  describe("contacts matched by the directory's matching key", () => {
    const existingContact = (id: string, attributes: Record<string, string>) => ({
      id,
      attributes: Object.entries(attributes).map(([key, value]) => ({
        id: `${id}-${key}`,
        attributeKey: { key },
        value,
        createdAt: new Date("2024-01-01"),
      })),
    });

    /** The contact ids of the attribute rows written by the raw upsert: its fourth bound array. */
    // The attribute upsert's contact ids, from its statement (the lock's statements come first).
    const upsertedContactIds = (): unknown =>
      vi
        .mocked(prisma.$executeRaw)
        .mock.calls.find(([sql]) =>
          (sql as unknown as string[]).join("").includes('INSERT INTO "ContactAttribute"')
        )?.[4];

    const attributeKeys = (keys: string[]) =>
      keys.map((key) => ({ id: `key-${key}`, key, name: key, dataType: "string" as const }));

    test("a contact matching several existing ones updates the one with its userId", async () => {
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        attributeKeys(["email", "userId", "plan"])
      );
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact("oldest", { email: "a@example.com", userId: "u-old" }),
        existingContact("same-user", { email: "a@example.com", userId: "u-1" }),
      ]);

      const result = await upsertBulkContacts(
        [
          {
            attributes: [
              { attributeKey: { key: "email", name: "email" }, value: "a@example.com" },
              { attributeKey: { key: "userId", name: "userId" }, value: "u-1" },
              { attributeKey: { key: "plan", name: "plan" }, value: "pro" },
            ],
          },
        ],
        mockWorkspaceId,
        mockDirectory
      );

      expect(result).toEqual({ ok: true, data: { contactIdxWithConflictingUserIds: [] } });
      expect(prisma.contact.createMany).not.toHaveBeenCalled();
      expect(upsertedContactIds()).toEqual(["same-user"]);
    });

    test("a contact matching several existing ones with no userId match updates the oldest", async () => {
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        attributeKeys(["email", "plan"])
      );
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact("oldest", { email: "a@example.com" }),
        existingContact("newer", { email: "a@example.com" }),
      ]);

      await upsertBulkContacts(
        [
          {
            attributes: [
              { attributeKey: { key: "email", name: "email" }, value: "a@example.com" },
              { attributeKey: { key: "plan", name: "plan" }, value: "pro" },
            ],
          },
        ],
        mockWorkspaceId,
        mockDirectory
      );

      expect(upsertedContactIds()).toEqual(["oldest"]);
    });

    /** The workspace is on the userId directory these tests upload to. */
    const onUserIdDirectory = () =>
      vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue({
        contactDirectory: { id: "directory_user", matchingKey: "userId" },
      } as never);

    test("a userId directory matches on userId", async () => {
      onUserIdDirectory();
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        attributeKeys(["userId", "plan"])
      );
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact("user-contact", { userId: "user-1" }),
      ]);

      await upsertBulkContacts(
        [
          {
            attributes: [
              { attributeKey: { key: "userId", name: "userId" }, value: "user-1" },
              { attributeKey: { key: "plan", name: "plan" }, value: "pro" },
            ],
          },
        ],
        mockWorkspaceId,
        { id: "directory_user", matchingKey: "userId" }
      );

      expect(prisma.contact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            directoryId: "directory_user",
            attributes: {
              some: {
                attributeKey: { key: "userId", directoryId: "directory_user" },
                value: { in: ["user-1"] },
              },
            },
          },
        })
      );
      expect(upsertedContactIds()).toEqual(["user-contact"]);
    });

    test("a userId directory skips a contact taking an email another contact has", async () => {
      onUserIdDirectory();
      // "taken@example.com" belongs to a contact that is not in the request.
      vi.mocked(prisma.contactAttribute.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        { value: "taken@example.com" },
      ]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValueOnce(
        attributeKeys(["userId", "email"])
      );
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existingContact("user-contact", { userId: "user-1", email: "old@example.com" }),
      ]);

      const result = await upsertBulkContacts(
        [
          // An update to the taken email and a new contact with it: both skipped.
          {
            attributes: [
              { attributeKey: { key: "userId", name: "userId" }, value: "user-1" },
              { attributeKey: { key: "email", name: "email" }, value: "taken@example.com" },
            ],
          },
          {
            attributes: [
              { attributeKey: { key: "userId", name: "userId" }, value: "user-2" },
              { attributeKey: { key: "email", name: "email" }, value: "taken@example.com" },
            ],
          },
          {
            attributes: [
              { attributeKey: { key: "userId", name: "userId" }, value: "user-3" },
              { attributeKey: { key: "email", name: "email" }, value: "free@example.com" },
            ],
          },
        ],
        mockWorkspaceId,
        { id: "directory_user", matchingKey: "userId" }
      );

      expect(result).toEqual({ ok: true, data: { contactIdxWithConflictingUserIds: [0, 1] } });
      expect(prisma.contactAttribute.findMany).toHaveBeenCalledWith({
        where: {
          attributeKey: { key: "email", directoryId: "directory_user" },
          value: { in: ["taken@example.com", "taken@example.com", "free@example.com"] },
        },
        select: { value: true },
      });
      expect(prisma.contact.createMany).toHaveBeenCalledWith({
        data: [{ id: "mock-id", directoryId: "directory_user", workspaceId: mockWorkspaceId }],
      });
    });
  });
});
