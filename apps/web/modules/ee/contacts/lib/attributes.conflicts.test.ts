import {
  attributeKeys,
  contactId,
  directoryId,
  keyRow,
  runTransactionCallbacks,
  userId,
  workspaceId,
} from "./__mocks__/attributes-setup";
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
import { requireWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { ContactIdentityTooLongError, updateAttributes } from "./attributes";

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
});
