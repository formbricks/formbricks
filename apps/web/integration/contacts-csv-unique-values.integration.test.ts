import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { startWhileLocked } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import type { TWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import { createContactsFromCSV } from "@/modules/ee/contacts/lib/contacts-csv-upload";

/**
 * A CSV import against real Postgres: an email or userId belongs to one contact of a directory, as identify
 * keeps them. The database doesn't enforce it (no unique index on attribute values), so the import does:
 * a row naming a value another contact holds is imported without it. The unit suites mock Prisma, so only
 * a real database shows which contacts actually end up with which values.
 */

let workspaceId: string;
let directory: TWorkspaceContactDirectory;
let keyIds: Record<string, string>;

const setUp = async (matchingKey: "email" | "userId") => {
  const organization = await prisma.organization.create({ data: { name: "CSV unique values Org" } });
  const created = await createWorkspaceWithContactDirectory(organization.id, "CSV");
  workspaceId = created.workspaceId;
  await prisma.contactDirectory.update({ where: { id: created.directoryId }, data: { matchingKey } });
  directory = { id: created.directoryId, matchingKey };
  const keys = ["userId", "email"];
  await prisma.contactAttributeKey.createMany({
    data: keys.map((key) => ({
      key,
      name: key,
      type: "default" as const,
      isUnique: true,
      workspaceId,
      directoryId: directory.id,
    })),
  });
  const rows = await prisma.contactAttributeKey.findMany({ where: { directoryId: directory.id } });
  keyIds = Object.fromEntries(rows.map((row) => [row.key, row.id]));
};

const seedContact = async (attributes: Record<string, string>) =>
  (
    await prisma.contact.create({
      data: {
        workspaceId,
        directoryId: directory.id,
        attributes: {
          create: Object.entries(attributes).map(([key, value]) => ({ attributeKeyId: keyIds[key], value })),
        },
      },
      select: { id: true },
    })
  ).id;

/** Every contact of the directory holding `value` under `key`. */
const holdersOf = async (key: string, value: string) =>
  (
    await prisma.contactAttribute.findMany({
      where: { attributeKeyId: keyIds[key], value },
      select: { contactId: true },
    })
  ).map(({ contactId }) => contactId);

const valueOf = async (contactId: string, key: string) =>
  (await prisma.contactAttribute.findFirst({ where: { contactId, attributeKeyId: keyIds[key] } }))?.value;

const importRows = (rows: Record<string, string>[], action: "skip" | "update" | "overwrite" = "update") =>
  createContactsFromCSV(rows, workspaceId, directory, action, {});

beforeEach(async () => {
  await resetDb();
});

describe("a userId directory", () => {
  beforeEach(async () => {
    await setUp("userId");
  });

  test.each(["update", "overwrite"] as const)(
    "a CSV %s keeps the legacy userId row intact",
    async (action) => {
      const userId = "x".repeat(501);
      const contactId = await seedContact({ userId });
      const identity = () =>
        prisma.contactAttribute.findFirstOrThrow({ where: { contactId, attributeKeyId: keyIds.userId } });
      const before = await identity();

      await importRows([{ userId, email: "new@example.com" }], action);

      expect(await identity()).toEqual(before);
      expect(await valueOf(contactId, "email")).toBe("new@example.com");
    }
  );

  test.each(["update", "overwrite"] as const)(
    "a CSV %s preserves unchanged legacy notes and caps changes",
    async (action) => {
      const userId = "legacy";
      const notes = "x".repeat(501);
      const { id } = await prisma.contactAttributeKey.create({
        data: { key: "notes", name: "Notes", workspaceId, directoryId: directory.id },
      });
      keyIds.notes = id;
      const contactId = await seedContact({ userId, notes });
      const row = () =>
        prisma.contactAttribute.findFirstOrThrow({ where: { contactId, attributeKeyId: id } });
      const original = await row();

      await importRows([{ userId, notes, email: "new@example.com" }], action);
      expect(await row()).toEqual(original);
      expect(await valueOf(contactId, "email")).toBe("new@example.com");

      await importRows([{ userId, notes: "y".repeat(501) }], action);
      expect(await valueOf(contactId, "notes")).toBe("y".repeat(500));
    }
  );

  test("refuses a new overlong identity before creating keys or importing earlier rows", async () => {
    await expect(
      importRows([{ userId: "first", plan: "paid" }, { userId: "x".repeat(501) }])
    ).rejects.toThrow("userId must be at most 500 characters (record 2)");
    expect(await holdersOf("userId", "first")).toEqual([]);
    expect(
      await prisma.contactAttributeKey.count({ where: { directoryId: directory.id, key: "plan" } })
    ).toBe(0);
  });

  test("a new row keeps its userId but not an email another contact holds", async () => {
    const ann = await seedContact({ userId: "ann", email: "ann@example.com" });

    const result = await importRows([{ userId: "bob", email: "ann@example.com" }]);

    expect(result).toMatchObject({ leftOutCounts: { email: 1, userId: 0 } });
    expect(await holdersOf("email", "ann@example.com")).toEqual([ann]);
    const [created] = await holdersOf("userId", "bob");
    expect(created).toBeDefined();
    expect(await valueOf(created, "email")).toBeUndefined();
  });

  test("an updated contact keeps its own email when the row names another contact's", async () => {
    const ann = await seedContact({ userId: "ann", email: "ann@example.com" });
    const bob = await seedContact({ userId: "bob", email: "bob@example.com" });

    for (const action of ["update", "overwrite"] as const) {
      const result = await importRows([{ userId: "bob", email: "ann@example.com" }], action);
      expect(result).toMatchObject({ leftOutCounts: { email: 1, userId: 0 } });
      expect(await holdersOf("email", "ann@example.com")).toEqual([ann]);
      expect(await valueOf(bob, "email")).toBe("bob@example.com");
    }
  });

  test("a row may restate its own contact's email", async () => {
    const ann = await seedContact({ userId: "ann", email: "ann@example.com" });

    const result = await importRows([{ userId: "ann", email: "ann@example.com" }]);

    expect(result).toMatchObject({ leftOutCounts: { email: 0, userId: 0 } });
    expect(await holdersOf("email", "ann@example.com")).toEqual([ann]);
  });

  test("an Email column is checked like email: another contact's address is left out", async () => {
    const ann = await seedContact({ userId: "ann", email: "ann@example.com" });

    const result = await importRows([{ userId: "bob", Email: "ann@example.com" }]);

    expect(result).toMatchObject({ leftOutCounts: { email: 1, userId: 0 } });
    expect(await holdersOf("email", "ann@example.com")).toEqual([ann]);
  });

  test("two columns for one key in a row are refused before anything is written", async () => {
    await expect(
      importRows([{ userId: "bob", email: "bob@example.com", Email: "other@example.com" }])
    ).rejects.toThrow('The columns "email" and "Email" set the same attribute');
    expect(await prisma.contact.count({ where: { directoryId: directory.id } })).toBe(0);
  });

  test("two rows sharing an email are refused before anything is written", async () => {
    await expect(
      importRows([
        { userId: "ann", email: "shared@example.com" },
        { userId: "bob", email: "shared@example.com" },
      ])
    ).rejects.toThrow("Duplicate emails found in the records");
    expect(await prisma.contact.count({ where: { directoryId: directory.id } })).toBe(0);
  });
});

describe("an email directory", () => {
  beforeEach(async () => {
    await setUp("email");
  });

  test.each(["update", "overwrite"] as const)(
    "a CSV %s rechecks a legacy userId changed after preflight",
    async (action) => {
      const email = "legacy@example.com";
      const userId = "u".repeat(501);
      const contactId = await seedContact({ email, userId });

      await expect(
        startWhileLocked(
          async (tx) => {
            await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ${contactId} FOR NO KEY UPDATE`;
            await tx.contactAttribute.updateMany({
              where: { contactId, attributeKeyId: keyIds.userId },
              data: { value: "short" },
            });
          },
          () => importRows([{ email, userId }], action)
        )
      ).rejects.toThrow("userId must be at most 500 characters (record 1)");
      expect(await valueOf(contactId, "userId")).toBe("short");
    }
  );

  test("refuses a changed overlong userId even when its first 500 characters match", async () => {
    const email = "legacy@example.com";
    const userId = "x".repeat(500);
    const id = await seedContact({ email, userId });

    await expect(importRows([{ email, UserId: userId + "y" }], "overwrite")).rejects.toThrow(
      "userId must be at most 500 characters (record 1)"
    );
    expect(await valueOf(id, "userId")).toBe(userId);
  });

  // The email picks the contact here, so it never clashes; a userId still belongs to one contact.
  test("a new contact doesn't take another contact's userId", async () => {
    const ann = await seedContact({ email: "ann@example.com", userId: "ann" });

    const result = await importRows([{ email: "new@example.com", userId: "ann" }]);

    expect(result).toMatchObject({ leftOutCounts: { email: 0, userId: 1 } });
    expect(await holdersOf("userId", "ann")).toEqual([ann]);
    expect(await holdersOf("email", "new@example.com")).toHaveLength(1);
  });
});
