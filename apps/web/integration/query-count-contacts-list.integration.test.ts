import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { listV3Contacts } from "@/app/api/v3/contacts/lib/operations";
import { type TApiOwner, seedOwner } from "@/integration/api-routes";
import { sessionOf } from "@/integration/dashboards-fixture";
import { countQueriesCold, explainCounts } from "@/integration/query-count";
import { resetDb } from "@/integration/reset-db";

/**
 * The contacts list must not read per row (ENG-3802): a full page costs the same statements as a page
 * of 5. Every contact has a value for each of the directory's attribute keys, which the list returns.
 */

vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => true),
}));

type TContactsPage = {
  data: { id: string; attributes: unknown[] }[];
  meta: { totalCount: number | null; nextCursor: string | null };
};

/** The list's default page size, which `limit` below asks for explicitly. */
const PAGE = 50;

const seedContacts = async (owner: TApiOwner, count: number): Promise<string> => {
  const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
    where: { id: owner.workspaceId },
    select: { contactDirectoryId: true },
  });
  if (!contactDirectoryId) throw new Error("seedOwner left the workspace without a directory");
  const keys = await prisma.contactAttributeKey.findMany({
    where: { directoryId: contactDirectoryId },
    select: { id: true, key: true },
  });
  const ids = Array.from({ length: count }, (_, index) => `${owner.workspaceId}c${index}`);
  await prisma.contact.createMany({
    data: ids.map((id, index) => ({
      id,
      directoryId: contactDirectoryId,
      createdAt: new Date(Date.UTC(2026, 0, 1) - index * 1_000),
    })),
  });
  await prisma.contactAttribute.createMany({
    data: ids.flatMap((contactId) =>
      keys.map(({ id: attributeKeyId, key }) => ({ contactId, attributeKeyId, value: `${key}-${contactId}` }))
    ),
  });
  return contactDirectoryId;
};

const readPage = async (owner: TApiOwner, contactDirectoryId: string) => {
  const response = await listV3Contacts({
    contactDirectoryId,
    searchParams: new URLSearchParams({ limit: String(PAGE), includeTotalCount: "true" }),
    authentication: sessionOf(owner.userId),
    requestId: "query-count",
    instance: "/api/v3/contact-directories",
  });
  return { status: response.status, body: (await response.json()) as TContactsPage };
};

describe("contacts list query count", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("is the same for 5 contacts and a full page", async () => {
    const small = await seedOwner("small");
    const smallDirectory = await seedContacts(small, 5);
    const large = await seedOwner("large");
    // One more than a page, so the page is full and has a next cursor.
    const largeDirectory = await seedContacts(large, PAGE + 1);

    const five = await countQueriesCold(() => readPage(small, smallDirectory));
    const full = await countQueriesCold(() => readPage(large, largeDirectory));

    expect(five.result.status).toBe(200);
    expect(full.result.status).toBe(200);
    expect(five.result.body.data).toHaveLength(5);
    expect(full.result.body.data).toHaveLength(PAGE);
    expect(full.result.body.meta).toMatchObject({ totalCount: PAGE + 1, nextCursor: expect.any(String) });
    // The four default keys `seedOwner` creates, each with a value on every contact.
    expect(full.result.body.data.every((contact) => contact.attributes.length === 4)).toBe(true);
    expect(five.count).toBeGreaterThan(0);
    expect(full.count, explainCounts("contacts list", { five, full })).toBe(five.count);
  });
});
