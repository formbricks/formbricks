import {
  attributeKeys,
  contactId,
  directoryId,
  keyRow,
  runTransactionCallbacks,
  userId,
  workspaceId,
} from "./__mocks__/attributes-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getContactAttributeKeysOfDirectory } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  getContactAttributes,
  hasEmailAttribute,
  hasUserIdAttribute,
} from "@/modules/ee/contacts/lib/contact-attributes";
import {
  ContactDirectoryMissingError,
  requireWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { formatAttributeMessage } from "./attribute-messages";
import { updateAttributes } from "./attributes";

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
    vi.mocked(prisma.$transaction).mockResolvedValue(undefined);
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

    expect(prisma.contactAttribute.upsert).not.toHaveBeenCalled();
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

    expect(vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update)).toEqual([
      { value: "13", valueNumber: 13, valueDate: null },
      {
        value: "2026-02-01T00:00:00.000Z",
        valueNumber: null,
        valueDate: new Date("2026-02-01T00:00:00.000Z"),
      },
    ]);
  });

  test("a value whose typed column differs from the stored one is written", async () => {
    // Same text, but the row predates the key's number type and has no valueNumber.
    await updateAttributes(contactId, userId, workspaceId, sameAttributes, false, [
      ...storedAttributes.filter(({ key }) => key !== "seats"),
      stored("seats", "12"),
    ]);

    expect(vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.update)).toEqual([
      { value: "12", valueNumber: 12, valueDate: null },
    ]);
  });

  test("a stored row under another key of the same name does not count as the current value", async () => {
    // The row belongs to a key the directory no longer has (e.g. after a directory change).
    await updateAttributes(contactId, userId, workspaceId, sameAttributes, false, [
      ...storedAttributes.filter(({ key }) => key !== "name"),
      { ...stored("name", "Jane"), attributeKeyId: "key-of-the-old-directory" },
    ]);

    expect(vi.mocked(prisma.contactAttribute.upsert).mock.calls.map(([args]) => args.where)).toEqual([
      { contactId_attributeKeyId: { contactId, attributeKeyId: "key-1" } },
    ]);
  });

  test("without stored attributes every existing value is written, as before", async () => {
    vi.mocked(getContactAttributes).mockResolvedValue({ name: "Jane", email: "jane@example.com" });

    await updateAttributes(contactId, userId, workspaceId, sameAttributes);

    expect(getContactAttributes).toHaveBeenCalledWith(contactId);
    expect(prisma.contactAttribute.upsert).toHaveBeenCalledTimes(4);
  });
});
