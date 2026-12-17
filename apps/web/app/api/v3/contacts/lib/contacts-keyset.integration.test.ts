import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { buildV3ContactsCursorWhere, buildV3ContactsOrderBy, buildV3ContactsWhere } from "./contacts-where";
import type { TV3ContactsSort } from "./parse-v3-contacts-list-query";

/**
 * ENG-7952: the contacts list's keyset query against real Postgres. Contacts that share a `createdAt` (a CSV
 * import writes many in one millisecond) must each land on exactly one page, in both sort orders, with the
 * cursor condition the list sends. The unit suite only checks the condition's shape.
 */

const PAGE_SIZE = 3;
const SHARED_CREATED_AT = new Date("2026-06-01T00:00:00.000Z");

let directoryId: string;
let contactIds: string[];

beforeEach(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Contacts keyset Org" } });
  const created = await createWorkspaceWithContactDirectory(organization.id, "Keyset");
  directoryId = created.directoryId;

  // Seven contacts on one timestamp between two others, so every page boundary falls inside the tie.
  const createdAts = [
    new Date("2026-05-31T00:00:00.000Z"),
    ...Array.from({ length: 7 }, () => SHARED_CREATED_AT),
    new Date("2026-06-02T00:00:00.000Z"),
  ];
  contactIds = [];
  for (const createdAt of createdAts) {
    const contact = await prisma.contact.create({
      data: { workspaceId: created.workspaceId, directoryId, createdAt },
      select: { id: true },
    });
    contactIds.push(contact.id);
  }
});

/** Every page of the directory's list, walked from the last row of each page as the list's cursor does. */
const walkPages = async (sortBy: TV3ContactsSort): Promise<string[][]> => {
  const where = buildV3ContactsWhere({ contactDirectoryId: directoryId, filters: [] });
  const pages: string[][] = [];
  let cursor: { value: string; id: string } | null = null;
  for (;;) {
    const rows: { id: string; createdAt: Date }[] = await prisma.contact.findMany({
      where: cursor ? { AND: [where, buildV3ContactsCursorWhere(cursor, sortBy)] } : where,
      orderBy: buildV3ContactsOrderBy(sortBy),
      take: PAGE_SIZE,
      select: { id: true, createdAt: true },
    });
    if (rows.length === 0) return pages;
    pages.push(rows.map(({ id }) => id));
    const last = rows[rows.length - 1];
    cursor = { value: last.createdAt.toISOString(), id: last.id };
  }
};

describe("contacts list keyset paging", () => {
  test.each<TV3ContactsSort>(["createdAt", "-createdAt"])(
    "sorted by %s, contacts sharing a createdAt are neither skipped nor repeated",
    async (sortBy) => {
      const pages = await walkPages(sortBy);
      const seen = pages.flat();

      expect(pages).toHaveLength(Math.ceil(contactIds.length / PAGE_SIZE));
      expect(new Set(seen).size).toBe(seen.length);
      expect([...seen].sort()).toEqual([...contactIds].sort());
    }
  );
});
