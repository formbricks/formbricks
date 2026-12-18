import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { ValidationError } from "@formbricks/types/errors";
import { getContactAttributeKeysOfDirectory } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  getContactAttributes,
  hasEmailAttribute,
  hasUserIdAttribute,
} from "@/modules/ee/contacts/lib/contact-attributes";
import {
  ContactDirectoryMissingError,
  lockWorkspaceDirectory,
  requireWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { formatAttributeMessage } from "./attribute-messages";
import { ContactIdentityTooLongError, updateAttributes } from "./attributes";
import { upsertAttributesInBatches } from "./directory-contact-bulk-sql";

vi.mock("@/lib/constants", () => ({
  MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT: 2,
}));
vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", () => ({
  getContactAttributeKeysOfDirectory: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contact-attributes", async () => {
  const actual = await vi.importActual("@/modules/ee/contacts/lib/contact-attributes");
  return {
    ...actual,
    getContactAttributes: vi.fn(),
    hasEmailAttribute: vi.fn(),
    hasUserIdAttribute: vi.fn(),
  };
});
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>();
  return { ...actual, lockWorkspaceDirectory: vi.fn(), requireWorkspaceContactDirectory: vi.fn() };
});
vi.mock("./directory-contact-bulk-sql", () => ({ upsertAttributesInBatches: vi.fn() }));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    contactAttribute: { upsert: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    contactAttributeKey: { createManyAndReturn: vi.fn(), findMany: vi.fn() },
    // The contact is in the workspace's directory unless a test says otherwise.
    contact: { findFirst: vi.fn(async () => ({ id: "contact-1" })) },
  },
}));

const contactId = "contact-1";
const userId = "user-1";
const workspaceId = "workspace-1";
const directoryId = "directory-1";

const attributeKeys: TContactAttributeKey[] = [
  {
    id: "key-1",
    key: "name",
    createdAt: new Date(),
    updatedAt: new Date(),
    isUnique: false,
    name: "Name",
    description: null,
    type: "default",
    dataType: "string",
    workspaceId: workspaceId,
  },
  {
    id: "key-2",
    key: "email",
    createdAt: new Date(),
    updatedAt: new Date(),
    isUnique: false,
    name: "Email",
    description: null,
    type: "default",
    dataType: "string",
    workspaceId: workspaceId,
  },
  {
    id: "key-3",
    key: "customAttr",
    createdAt: new Date(),
    updatedAt: new Date(),
    isUnique: false,
    name: "Custom Attribute",
    description: null,
    type: "custom",
    dataType: "string",
    workspaceId: workspaceId,
  },
];

/** A full attribute-key row, as `createManyAndReturn` and `findMany` return it. */
const keyRow = (id: string, key: string): TContactAttributeKey & { directoryId: string | null } => ({
  ...attributeKeys[2],
  id,
  key,
  name: key,
  directoryId: null,
});

/** Interactive transactions run their callback against the mocked client, as Prisma's tx would. */
const runTransactionCallbacks = () =>
  vi
    .mocked(prisma.$transaction)
    .mockImplementation(async (arg: unknown) =>
      typeof arg === "function" ? (arg as (tx: typeof prisma) => unknown)(prisma) : undefined
    );

describe("updateAttributes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    // Set default mock return values - these will be overridden in individual tests
    vi.mocked(getContactAttributes).mockResolvedValue({});
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
  });

  test("writes nothing when the contact is not in the directory the keys come from", async () => {
    // The workspace changed directory after the caller found the contact.
    vi.mocked(prisma.contact.findFirst).mockResolvedValueOnce(null);

    await expect(updateAttributes(contactId, userId, workspaceId, { name: "Jane" })).rejects.toThrow(
      "contact"
    );
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: { id: contactId, directoryId },
      select: { id: true },
    });
    expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
    expect(prisma.contactAttributeKey.createManyAndReturn).not.toHaveBeenCalled();
    expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalled();
  });

  test("updates existing attributes", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { name: "John", email: "john@example.com" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.messages).toBeUndefined();
  });

  test("skips updating email if it already exists", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(true);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { name: "John", email: "john@example.com" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(prisma.$transaction).toHaveBeenCalled();

    expect(result.success).toBe(true);
    expect(result.messages).toContainEqual({ code: "email_already_exists", params: {} });
  });

  test("skips updating userId if it already exists", async () => {
    const attributeKeysWithUserId: TContactAttributeKey[] = [
      ...attributeKeys,
      {
        id: "key-4",
        key: "userId",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: true,
        name: "User ID",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
    ];
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeysWithUserId);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", userId: "old-user-id" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(true);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { name: "John", userId: "duplicate-user-id" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(prisma.$transaction).toHaveBeenCalled();

    expect(result.success).toBe(true);
    expect(result.messages).toContainEqual({ code: "userid_already_exists", params: {} });
    expect(result.ignoreUserIdAttribute).toBe(true);
  });

  test("skips updating both email and userId if both already exist", async () => {
    const attributeKeysWithUserId: TContactAttributeKey[] = [
      ...attributeKeys,
      {
        id: "key-4",
        key: "userId",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: true,
        name: "User ID",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
    ];
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeysWithUserId);
    vi.mocked(getContactAttributes).mockResolvedValue({
      name: "Jane",
      email: "old@example.com",
      userId: "old-user-id",
    });
    vi.mocked(hasEmailAttribute).mockResolvedValue(true);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(true);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { name: "John", email: "duplicate@example.com", userId: "duplicate-user-id" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(prisma.$transaction).toHaveBeenCalled();

    expect(result.success).toBe(true);
    expect(result.messages).toContainEqual({ code: "email_already_exists", params: {} });
    expect(result.messages).toContainEqual({ code: "userid_already_exists", params: {} });
    expect(result.ignoreEmailAttribute).toBe(true);
    expect(result.ignoreUserIdAttribute).toBe(true);
  });

  test("creates new attributes if under limit", async () => {
    // Use name and email keys (2 existing keys), MAX is mocked to 2
    // We update existing attributes, no new ones created
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([attributeKeys[0], attributeKeys[1]]); // name, email
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { name: "John", email: "john@example.com" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(prisma.$transaction).toHaveBeenCalled();

    expect(result.success).toBe(true);
    expect(result.messages).toBeUndefined();
  });

  test("does not create new attributes if over the limit", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    // Include email to satisfy the "at least one of email or userId" requirement
    const attributes = { name: "John", email: "john@example.com", new_attr: "val" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(result.success).toBe(true);
    expect(result.messages?.[0]).toEqual(
      expect.objectContaining({
        code: "attribute_limit_exceeded",
        params: expect.objectContaining({ count: "1" }),
      })
    );
  });

  test("skips creating reserved future default attributes", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([attributeKeys[1]]);
    vi.mocked(getContactAttributes).mockResolvedValue({ email: "jane@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });

    const result = await updateAttributes(contactId, userId, workspaceId, {
      email: "john@example.com",
      user_id: "future-safe",
    });

    expect(result.success).toBe(true);
    expect(result.errors).toContainEqual({
      code: "reserved_attribute_keys",
      params: {
        issue:
          "Reserved attribute key(s): user_id. These keys are reserved for the v5.1 safe-identifier default attribute migration and cannot be created as custom attributes.",
      },
    });
    expect(prisma.contactAttributeKey.createManyAndReturn).not.toHaveBeenCalled();
  });

  test("returns success with only email attribute", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([attributeKeys[1]]); // email key
    vi.mocked(getContactAttributes).mockResolvedValue({ email: "existing@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { email: "updated@example.com" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    expect(result.success).toBe(true);
    expect(result.messages).toBeUndefined();
  });

  test("deletes non-default attributes when deleteRemovedAttributes is true", async () => {
    // Reset mocks explicitly for this test
    vi.mocked(prisma.contactAttribute.deleteMany).mockClear();

    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({
      name: "Jane",
      email: "jane@example.com",
      customAttr: "oldValue",
    });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 1 });
    const attributes = { name: "John", email: "john@example.com" };
    // Pass deleteRemovedAttributes: true to enable deletion behavior
    const result = await updateAttributes(contactId, userId, workspaceId, attributes, true);
    // Only customAttr (key-3) should be deleted, not name (key-1) or email (key-2)
    expect(prisma.contactAttribute.deleteMany).toHaveBeenCalledWith({
      where: {
        contactId,
        attributeKeyId: {
          in: ["key-3"],
        },
      },
    });
    expect(result.success).toBe(true);
    expect(result.messages).toBeUndefined();
  });

  test("does not delete attributes when deleteRemovedAttributes is false (default behavior)", async () => {
    // Reset mocks explicitly for this test
    vi.mocked(prisma.contactAttribute.deleteMany).mockClear();

    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({
      name: "Jane",
      email: "jane@example.com",
      customAttr: "oldValue",
    });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    const attributes = { name: "John", email: "john@example.com" };
    // Default behavior (deleteRemovedAttributes: false) should NOT delete existing attributes
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);
    // deleteMany should NOT be called since we're merging, not replacing
    expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.messages).toBeUndefined();
  });

  test("does not delete default attributes even when deleteRemovedAttributes is true", async () => {
    // Reset mocks explicitly for this test
    vi.mocked(prisma.contactAttribute.deleteMany).mockClear();

    // Note: DEFAULT_ATTRIBUTES includes: email, userId, firstName, lastName (not "name")
    const attributeKeysWithDefaults: TContactAttributeKey[] = [
      {
        id: "key-2",
        key: "email",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: false,
        name: "Email",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
      {
        id: "key-4",
        key: "userId",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: false,
        name: "User ID",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
      {
        id: "key-5",
        key: "firstName",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: false,
        name: "First Name",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
      {
        id: "key-3",
        key: "customAttr",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: false,
        name: "Custom Attribute",
        description: null,
        type: "custom",
        dataType: "string",
        workspaceId: workspaceId,
      },
    ];
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeysWithDefaults);
    vi.mocked(getContactAttributes).mockResolvedValue({
      email: "test@example.com",
      userId: "user-123",
      firstName: "John",
    });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });
    const attributes = { customAttr: "value" };
    // Pass deleteRemovedAttributes: true to test that default attributes are still preserved
    const result = await updateAttributes(contactId, userId, workspaceId, attributes, true);
    // Should not delete default attributes (email, userId, firstName) - deleteMany should not be called
    // since all current attributes are default attributes
    expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
  });

  test("preserves existing email when empty string is submitted", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "existing@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });

    // Attempt to clear email by submitting empty string
    const attributes = { name: "John", email: "" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);

    // Verify that the transaction was called with the preserved email
    expect(prisma.$transaction).toHaveBeenCalled();
    const transactionCall = vi.mocked(prisma.$transaction).mock.calls[0][0];
    // The email should be preserved (existing@example.com), not cleared
    expect(transactionCall).toHaveLength(2); // name and email
    expect(result.success).toBe(true);
  });

  test("allows clearing userId when empty string is submitted", async () => {
    const attributeKeysWithUserId: TContactAttributeKey[] = [
      ...attributeKeys,
      {
        id: "key-4",
        key: "userId",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: true,
        name: "User ID",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
    ];
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeysWithUserId);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", userId: "existing-user-id" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });

    // Clear userId by submitting empty string - this should be allowed
    const attributes = { name: "John", userId: "" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);

    // Verify that the transaction was called
    expect(prisma.$transaction).toHaveBeenCalled();
    const transactionCall = vi.mocked(prisma.$transaction).mock.calls[0][0];
    // Only name and userId (empty) should be in the transaction
    expect(transactionCall).toHaveLength(2); // name and userId (with empty value)
    expect(result.success).toBe(true);
  });

  test("preserves existing values when both email and userId would be cleared", async () => {
    const attributeKeysWithBoth: TContactAttributeKey[] = [
      ...attributeKeys,
      {
        id: "key-4",
        key: "userId",
        createdAt: new Date(),
        updatedAt: new Date(),
        isUnique: true,
        name: "User ID",
        description: null,
        type: "default",
        dataType: "string",
        workspaceId: workspaceId,
      },
    ];
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeysWithBoth);
    vi.mocked(getContactAttributes).mockResolvedValue({
      name: "Jane",
      email: "existing@example.com",
      userId: "existing-user-id",
    });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });

    // Attempt to clear both email and userId
    const attributes = { name: "John", email: "", userId: "" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);

    expect(result.success).toBe(true);
    expect(result.messages).toContainEqual({ code: "email_or_userid_required", params: {} });
  });

  test("coerces boolean attribute values to strings", async () => {
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
    vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 0 });

    const attributes = { name: true, email: "john@example.com" };
    const result = await updateAttributes(contactId, userId, workspaceId, attributes);

    expect(result.success).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalled();
    const transactionCall = vi.mocked(prisma.$transaction).mock.calls[0][0];
    // Both name (coerced from boolean) and email should be upserted
    expect(transactionCall).toHaveLength(2);
  });

  // ENG-4019: Postgres `text` cannot hold U+0000. A value that would reach it is refused before any write;
  // a value under a key that is skipped anyway leaves the rest of the request to go through, as before.
  describe("NULL bytes (ENG-4019)", () => {
    const expectRefused = async (attributes: Record<string, string>, key: string) => {
      const update = updateAttributes(contactId, userId, workspaceId, attributes, true);

      await expect(update).rejects.toThrow(ValidationError);
      await expect(update).rejects.toThrow(`Attribute "${key}" must not contain NULL bytes`);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
      vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    });

    test("refuses a NULL byte in a value written to an existing key", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);

      await expectRefused({ email: "jane@example.com", name: "Jo\u0000hn" }, "name");
    });

    test("refuses a NULL byte in a value that would create a key", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([attributeKeys[1]]);

      await expectRefused({ email: "jane@example.com", plan: "pro\u0000" }, "plan");
    });

    test("refuses a NULL byte in the email before looking it up", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);

      await expectRefused({ email: "jane@example.com\u0000" }, "email");
      expect(hasEmailAttribute).not.toHaveBeenCalled();
    });

    test.each([
      ["an invalid key", [attributeKeys[1]], { "Bad Key!": "x\u0000" }],
      ["a reserved key", [attributeKeys[1]], { user_id: "x\u0000" }],
      ["a key over the attribute limit", attributeKeys, { plan: "x\u0000" }],
    ])("lets the rest through when the value sits under %s", async (_, keys, skipped) => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(keys);

      const result = await updateAttributes(contactId, userId, workspaceId, {
        email: "john@example.com",
        ...skipped,
      });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledOnce();
      expect(prisma.contactAttributeKey.createManyAndReturn).not.toHaveBeenCalled();
    });
  });

  // ENG-1744: an incompressible value over the index's byte cap failed the whole write. A custom value is
  // truncated to 500 characters; an identity is refused before any read or write, never shortened.
  describe("value length cap (ENG-1744)", () => {
    beforeEach(() => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
      vi.mocked(hasEmailAttribute).mockResolvedValue(false);
      vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    });

    test.each(["userId", "email"])("refuses a 501-character %s before any write", async (key) => {
      const update = updateAttributes(contactId, userId, workspaceId, { [key]: "x".repeat(501) }, true);

      await expect(update).rejects.toThrow(ContactIdentityTooLongError);
      await expect(update).rejects.toThrow(`${key} must be at most 500 characters`);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
      expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalled();
    });

    // The contact page sends every attribute back on save; an identity stored before the cap must not block it.
    test("lets through the overlong userId the contact already holds", async () => {
      const storedUserId = "s".repeat(600);
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([
        ...attributeKeys,
        { ...attributeKeys[0], id: "key-userid", key: "userId", name: "User ID" },
      ]);
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", userId: storedUserId });

      const result = await updateAttributes(contactId, storedUserId, workspaceId, {
        userId: storedUserId,
        name: "Jo",
      });

      expect(result.success).toBe(true);
      const writes = vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update);
      expect(writes).toEqual([expect.objectContaining({ value: "Jo" })]);
    });

    test("leaves an overlong custom value the contact already holds, rather than rewriting it truncated", async () => {
      const storedNote = "n".repeat(600);
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", customAttr: storedNote });

      const result = await updateAttributes(contactId, userId, workspaceId, {
        customAttr: storedNote,
        name: "Jo",
      });

      expect(result.success).toBe(true);
      const writes = vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update);
      expect(writes).toEqual([expect.objectContaining({ value: "Jo" })]);
    });

    // The email lookup's own check (`ZUserEmail`) stops at 255: a longer one is a 400, not its 500.
    test("keeps an email of 255 characters", async () => {
      const email = `${"e".repeat(243)}@example.com`;
      const result = await updateAttributes(contactId, userId, workspaceId, { email });

      expect(result.success).toBe(true);
      expect(prisma.contactAttribute.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ value: email }) })
      );
    });

    test.each([256, 501])(
      "refuses a changed %i-character email before the lookup or any write",
      async (length) => {
        const email = `${"e".repeat(length - 12)}@example.com`;
        const update = updateAttributes(contactId, userId, workspaceId, { email }, true);

        await expect(update).rejects.toThrow(ContactIdentityTooLongError);
        expect(hasEmailAttribute).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
        expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalled();
      }
    );

    test("refuses a changed 501-character userId before its lookup", async () => {
      const update = updateAttributes(contactId, userId, workspaceId, { userId: "u".repeat(501) });

      await expect(update).rejects.toThrow(ContactIdentityTooLongError);
      expect(hasUserIdAttribute).not.toHaveBeenCalled();
    });

    test("lets through the overlong email the contact already holds, without looking it up", async () => {
      const storedEmail = `${"e".repeat(588)}@example.com`;
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: storedEmail });

      const result = await updateAttributes(contactId, userId, workspaceId, {
        email: storedEmail,
        name: "Jo",
      });

      expect(result.success).toBe(true);
      expect(hasEmailAttribute).not.toHaveBeenCalled();
      const writes = vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update);
      expect(writes).toEqual([expect.objectContaining({ value: "Jo" })]);
    });

    // A blank userId restores the stored one; written again it would be cut to 500.
    test("does not rewrite a restored overlong userId truncated", async () => {
      const storedUserId = "s".repeat(600);
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([
        ...attributeKeys,
        { ...attributeKeys[0], id: "key-userid", key: "userId", name: "User ID" },
      ]);
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", userId: storedUserId });

      const result = await updateAttributes(contactId, storedUserId, workspaceId, { userId: "", name: "Jo" });

      expect(result.success).toBe(true);
      const writes = vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update);
      expect(writes).toEqual([expect.objectContaining({ value: "Jo" })]);
    });

    test("refuses a NULL byte past the cap on an existing key", async () => {
      const update = updateAttributes(contactId, userId, workspaceId, {
        name: `${"a".repeat(500)}\u0000`,
      });

      await expect(update).rejects.toThrow("must not contain NULL bytes");
      expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
    });

    test("truncates an overlong custom value and writes the other attributes", async () => {
      const incompressible = randomBytes(4500).toString("hex");
      const result = await updateAttributes(contactId, userId, workspaceId, {
        customAttr: incompressible,
        name: "Jo",
      });

      expect(result.success).toBe(true);
      const writes = vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update);
      expect(writes).toContainEqual(expect.objectContaining({ value: incompressible.slice(0, 500) }));
      expect(writes).toContainEqual(expect.objectContaining({ value: "Jo" }));
    });
  });

  describe("concurrent-identify deadlock protection (ENG-2252)", () => {
    test("upserts existing attributes in attributeKeyId order regardless of payload key order", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
      vi.mocked(hasEmailAttribute).mockResolvedValue(false);

      // Payload in the exact reverse of attributeKeyId order — the ordering that deadlocks against a
      // concurrent ascending payload when upserts lock rows in caller order.
      const attributes = { customAttr: "c", email: "john@example.com", name: "John" };
      const result = await updateAttributes(contactId, userId, workspaceId, attributes);

      expect(result.success).toBe(true);
      const upsertedKeyIds = vi
        .mocked(prisma.contactAttribute.upsert)
        .mock.calls.map(([args]) => args.where.contactId_attributeKeyId?.attributeKeyId);
      expect(upsertedKeyIds).toEqual(["key-1", "key-2", "key-3"]);
    });

    test("retries the upsert transaction once when it deadlocks, and succeeds", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(attributeKeys);
      vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });
      vi.mocked(hasEmailAttribute).mockResolvedValue(false);
      // The driver-adapter deadlock shape seen in Sentry (FORMBRICKS-19P).
      vi.mocked(prisma.$transaction)
        .mockRejectedValueOnce(new Error("deadlock detected"))
        .mockResolvedValueOnce(undefined);

      const result = await updateAttributes(contactId, userId, workspaceId, {
        name: "John",
        email: "john@example.com",
      });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    test("creates new attribute keys in key order regardless of payload key order", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([]);
      vi.mocked(getContactAttributes).mockResolvedValue({});
      runTransactionCallbacks();
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([
        keyRow("key-alpha", "alpha"),
        keyRow("key-zeta", "zeta"),
      ]);

      const result = await updateAttributes(contactId, userId, workspaceId, { zeta: "1", alpha: "2" });

      expect(result.success).toBe(true);
      const { data } = vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mock.calls[0][0] ?? {};
      expect([data].flat().map((row) => row?.key)).toEqual(["alpha", "zeta"]);
    });
  });

  describe("contact directory (ENG-7493)", () => {
    beforeEach(() => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([]);
      vi.mocked(getContactAttributes).mockResolvedValue({});
      vi.mocked(hasEmailAttribute).mockResolvedValue(false);
      runTransactionCallbacks();
    });

    test("refuses a workspace with no directory before reading or writing anything", async () => {
      vi.mocked(requireWorkspaceContactDirectory).mockRejectedValue(new ContactDirectoryMissingError());

      await expect(
        updateAttributes(contactId, userId, workspaceId, { plan: "pro", email: "a@b.co" })
      ).rejects.toThrow(ContactDirectoryMissingError);
      expect(requireWorkspaceContactDirectory).toHaveBeenCalledWith(workspaceId);
      expect(getContactAttributeKeysOfDirectory).not.toHaveBeenCalled();
      expect(prisma.contactAttributeKey.createManyAndReturn).not.toHaveBeenCalled();
      expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    test("reads the keys of the workspace's directory", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([
        keyRow("key-plan", "plan"),
      ]);

      await updateAttributes(contactId, userId, workspaceId, { plan: "pro" });

      expect(getContactAttributeKeysOfDirectory).toHaveBeenCalledWith(directoryId);
    });

    test("creates a new key on the directory, with the sending workspace as its origin", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([
        keyRow("key-plan", "plan"),
      ]);

      await updateAttributes(contactId, userId, workspaceId, { plan: "pro" });

      const { data } = vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mock.calls[0][0] ?? {};
      expect([data].flat()).toEqual([expect.objectContaining({ key: "plan", directoryId, workspaceId })]);
    });

    // An email or userId held by a contact created from another workspace of a shared directory is
    // still taken: the checks count the whole directory.
    test("checks email and userId duplicates across the whole directory", async () => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([
        keyRow("key-email", "email"),
        keyRow("key-userId", "userId"),
      ]);

      await updateAttributes(contactId, userId, workspaceId, { email: "a@b.co", userId: "u-2" });

      expect(hasEmailAttribute).toHaveBeenCalledWith("a@b.co", directoryId, contactId);
      expect(hasUserIdAttribute).toHaveBeenCalledWith("u-2", directoryId, contactId);
    });
  });

  describe("concurrent identify calls creating the same new key (ENG-4018)", () => {
    const racedKey = keyRow("key-raced", "plan");
    const upsertedValues = () =>
      vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => ({
        attributeKeyId: args.where.contactId_attributeKeyId?.attributeKeyId,
        value: args.update.value,
      }));

    beforeEach(() => {
      vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue([]);
      vi.mocked(getContactAttributes).mockResolvedValue({});
      runTransactionCallbacks();
    });

    test("skips duplicate keys instead of failing with P2002", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([racedKey]);

      await updateAttributes(contactId, userId, workspaceId, { plan: "pro" });

      expect(prisma.contactAttributeKey.createManyAndReturn).toHaveBeenCalledWith(
        expect.objectContaining({ skipDuplicates: true })
      );
    });

    test("writes onto the key a concurrent call created, without claiming to have created it", async () => {
      // The key already existed when this call inserted it, so nothing comes back as created.
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([racedKey]);

      const result = await updateAttributes(contactId, userId, workspaceId, { plan: "pro" });

      expect(result.success).toBe(true);
      expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledWith({
        where: { directoryId, key: { in: ["plan"] } },
      });
      expect(upsertedValues()).toEqual([{ attributeKeyId: "key-raced", value: "pro" }]);
      expect(result.messages?.some((m) => m.code === "new_attribute_created") ?? false).toBe(false);
    });

    test("writes created and raced keys together and reports only the created ones", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([
        keyRow("key-seats", "seats"),
      ]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([racedKey]);

      const result = await updateAttributes(contactId, userId, workspaceId, { seats: "5", plan: "pro" });

      expect(result.success).toBe(true);
      expect(upsertedValues()).toEqual(
        expect.arrayContaining([
          { attributeKeyId: "key-seats", value: "5" },
          { attributeKeyId: "key-raced", value: "pro" },
        ])
      );
      expect(result.messages?.filter((m) => m.code === "new_attribute_created")).toEqual([
        { code: "new_attribute_created", params: { key: "seats", dataType: "string" } },
      ]);
    });

    test("checks a value against the dataType the winning call chose", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([{ ...racedKey, dataType: "number" }]);

      const result = await updateAttributes(contactId, userId, workspaceId, { plan: "not-a-number" });

      expect(result.success).toBe(true);
      expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
      expect(result.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "attribute_type_validation_error",
            params: expect.objectContaining({ key: "plan", dataType: "number" }),
          }),
        ])
      );
    });

    // In a shared directory the winning call may come from another workspace, and a directory's default
    // keys have no workspace at all; the key is still this directory's key, so the value is written.
    test("writes onto a raced key that another workspace of the directory created", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([
        { ...racedKey, workspaceId: "workspace-2" },
        { ...keyRow("key-seats", "seats"), workspaceId: null },
      ]);

      const result = await updateAttributes(contactId, userId, workspaceId, { plan: "pro", seats: "5" });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(upsertedValues()).toEqual(
        expect.arrayContaining([
          { attributeKeyId: "key-raced", value: "pro" },
          { attributeKeyId: "key-seats", value: "5" },
        ])
      );
    });

    test("does not re-read keys when every key was created by this call", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([
        keyRow("key-plan", "plan"),
      ]);

      await updateAttributes(contactId, userId, workspaceId, { plan: "pro" });

      expect(prisma.contactAttributeKey.findMany).not.toHaveBeenCalled();
      expect(upsertedValues()).toEqual([{ attributeKeyId: "key-plan", value: "pro" }]);
    });

    test("runs the transaction again when a skipped key is gone by the re-read", async () => {
      // First attempt: skipped, then not found (deleted in between). Second attempt: created.
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn)
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([keyRow("key-plan", "plan")]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([]);

      const result = await updateAttributes(contactId, userId, workspaceId, { plan: "pro" });

      expect(result.success).toBe(true);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(upsertedValues()).toEqual([{ attributeKeyId: "key-plan", value: "pro" }]);
    });

    test("fails rather than drop a value when the skipped key keeps vanishing", async () => {
      vi.mocked(prisma.contactAttributeKey.createManyAndReturn).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany).mockResolvedValue([]);

      await expect(updateAttributes(contactId, userId, workspaceId, { plan: "pro" })).rejects.toThrow(
        "A raced attribute key vanished before the re-read"
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
    });
  });
});

describe("formatAttributeMessage", () => {
  test("describes the duplicate email/userId checks as directory-scoped", () => {
    // Contacts belong to a contact directory, so the duplicate checks behind these two codes look across
    // the directory, and the UI renders the same conditions via workspace.contacts.attributes_msg_*.
    expect(formatAttributeMessage({ code: "email_already_exists", params: {} })).toBe(
      "The email already exists in this contact directory and was not updated."
    );
    expect(formatAttributeMessage({ code: "userid_already_exists", params: {} })).toBe(
      "The userId already exists in this contact directory and was not updated."
    );
  });

  test("interpolates every occurrence of a param", () => {
    expect(
      formatAttributeMessage({
        code: "attribute_type_validation_error",
        params: { error: "Not a number", key: "age", dataType: "number" },
      })
    ).toBe("Not a number (attribute 'age' has dataType: number)");
  });

  test("falls back to the raw code when no template exists", () => {
    expect(formatAttributeMessage({ code: "some_unmapped_code", params: {} })).toBe("some_unmapped_code");
  });
});

// ENG-7955: identify passes the attributes it already loaded, so they are not read again and an
// unchanged value takes no row lock.
describe("updateAttributes with the stored attributes the caller loaded", () => {
  const stored = (key: string, value: string, typed: { valueNumber?: number; valueDate?: Date } = {}) =>
    ({
      id: `stored-${key}`,
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      attributeKeyId: typedKeys.find((attributeKey) => attributeKey.key === key)?.id ?? `stale-${key}`,
      key,
      dataType: typed.valueNumber !== undefined ? "number" : typed.valueDate ? "date" : "string",
      value,
      valueNumber: typed.valueNumber ?? null,
      valueDate: typed.valueDate ?? null,
    }) as const;
  const signedUpAt = new Date("2026-01-01T00:00:00.000Z");
  const typedKeys = [
    ...attributeKeys,
    { ...keyRow("key-seats", "seats"), dataType: "number" as const },
    { ...keyRow("key-signed-up", "signedUpAt"), dataType: "date" as const },
  ];
  const storedAttributes = [
    stored("name", "Jane"),
    stored("email", "jane@example.com"),
    stored("seats", "12", { valueNumber: 12 }),
    stored("signedUpAt", signedUpAt.toISOString(), { valueDate: new Date(signedUpAt) }),
  ];
  const sameAttributes = {
    name: "Jane",
    email: "jane@example.com",
    seats: 12,
    signedUpAt: "2026-01-01T00:00:00.000Z",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    vi.mocked(getContactAttributeKeysOfDirectory).mockResolvedValue(typedKeys);
    vi.mocked(hasEmailAttribute).mockResolvedValue(false);
    vi.mocked(hasUserIdAttribute).mockResolvedValue(false);
    vi.mocked(prisma.contact.findFirst, { partial: true }).mockResolvedValue({ id: contactId });
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: contactId }])
      .mockResolvedValueOnce(typedKeys)
      .mockResolvedValueOnce(typedKeys);
    runTransactionCallbacks();
  });

  test("does not read the contact's attributes again", async () => {
    await updateAttributes(contactId, userId, workspaceId, sameAttributes, false, storedAttributes);

    expect(getContactAttributes).not.toHaveBeenCalled();
  });

  test("writes nothing when every value equals the stored typed columns", async () => {
    const result = await updateAttributes(
      contactId,
      userId,
      workspaceId,
      sameAttributes,
      false,
      storedAttributes
    );

    expect(upsertAttributesInBatches).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      messages: undefined,
      errors: undefined,
      ignoreEmailAttribute: false,
      ignoreUserIdAttribute: false,
    });
  });

  test("writes only the values that changed", async () => {
    await updateAttributes(
      contactId,
      userId,
      workspaceId,
      { ...sameAttributes, seats: 13, signedUpAt: "2026-02-01T00:00:00.000Z" },
      false,
      storedAttributes
    );

    expect(upsertAttributesInBatches).toHaveBeenCalledExactlyOnceWith(prisma, [
      expect.objectContaining({ value: "13", valueNumber: 13, valueDate: null }),
      expect.objectContaining({
        value: "2026-02-01T00:00:00.000Z",
        valueNumber: null,
        valueDate: new Date("2026-02-01T00:00:00.000Z"),
      }),
    ]);
  });

  test("a value whose typed column differs from the stored one is written", async () => {
    // Same text, but the row predates the key's number type and has no valueNumber.
    await updateAttributes(contactId, userId, workspaceId, sameAttributes, false, [
      ...storedAttributes.filter(({ key }) => key !== "seats"),
      stored("seats", "12"),
    ]);

    expect(upsertAttributesInBatches).toHaveBeenCalledExactlyOnceWith(prisma, [
      expect.objectContaining({ value: "12", valueNumber: 12, valueDate: null }),
    ]);
  });

  test("a stored row under another key of the same name does not count as the current value", async () => {
    // The row belongs to a key the directory no longer has (e.g. after a directory change).
    await updateAttributes(contactId, userId, workspaceId, sameAttributes, false, [
      ...storedAttributes.filter(({ key }) => key !== "name"),
      { ...stored("name", "Jane"), attributeKeyId: "key-of-the-old-directory" },
    ]);

    expect(upsertAttributesInBatches).toHaveBeenCalledExactlyOnceWith(prisma, [
      expect.objectContaining({ contactId, attributeKeyId: "key-1" }),
    ]);
  });

  test("without stored attributes every existing value is written, as before", async () => {
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });

    await updateAttributes(contactId, userId, workspaceId, sameAttributes);

    expect(getContactAttributes).toHaveBeenCalledWith(contactId);
    expect(prisma.contactAttribute.upsert).toHaveBeenCalledTimes(4);
  });
});
