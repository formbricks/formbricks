import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  bulk,
  contactsWithEmail,
  keyAuth,
  layout,
  problemOf,
  resultOf,
  seed,
  uniqueEmail,
} from "@/app/api/v3/contacts/lib/__fixtures__/bulk-operations-integration";
import { V3_CONTACTS_BULK_MAX_ROWS } from "@/app/api/v3/contacts/lib/limits";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";

/** Keys a bulk contact upsert creates, and batches refused before anything is written (ENG-7746). */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("keys the directory lacks", () => {
  test("are created named after the key, with a type detected from the values", async () => {
    await resultOf(
      await bulk(keyAuth("writeA"), layout.directoryD, [
        { email: uniqueEmail(), favourite_colour: "blue", visits: 3 },
        { email: uniqueEmail(), visits: "7" },
      ])
    );

    const keys = await prisma.contactAttributeKey.findMany({
      where: { directoryId: layout.directoryD, key: { in: ["favourite_colour", "visits"] } },
      select: { key: true, name: true, dataType: true, workspaceId: true },
      orderBy: { key: "asc" },
    });
    expect(keys).toEqual([
      {
        key: "favourite_colour",
        name: "favourite_colour",
        dataType: "string",
        workspaceId: layout.workspaceA,
      },
      { key: "visits", name: "visits", dataType: "number", workspaceId: layout.workspaceA },
    ]);
  });

  test("an existing key keeps its name", async () => {
    await prisma.contactAttributeKey.update({
      where: { directoryId_key: { directoryId: layout.directoryD, key: "plan" } },
      data: { name: "Plan" },
    });
    await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email: uniqueEmail(), plan: "x" }]));
    const plan = await prisma.contactAttributeKey.findUniqueOrThrow({
      where: { directoryId_key: { directoryId: layout.directoryD, key: "plan" } },
    });
    expect(plan.name).toBe("Plan");
  });

  test.each([
    ["not a safe identifier", "Not Safe"],
    ["reserved", "first_name"],
  ])("a new key that is %s answers 422 and writes nothing", async (_label, key) => {
    const email = uniqueEmail();
    const response = await bulk(keyAuth("writeA"), layout.directoryD, [
      { email },
      { email: uniqueEmail(), [key]: "v" },
    ]);

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]?.name).toBe(`contacts.1.attributes.${key}`);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(0);
    expect(await prisma.contactAttributeKey.count({ where: { key } })).toBe(0);
  });

  test("past the directory's key cap answers 422 limit_exceeded and writes nothing", async () => {
    const current = await prisma.contactAttributeKey.count({ where: { directoryId: layout.directoryF } });
    const room = MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT - current;
    const email = uniqueEmail();
    const row = Object.fromEntries(Array.from({ length: room + 1 }, (_, i) => [`cap_key_${i}`, "v"]));

    const over = await bulk(keyAuth("writeC"), layout.directoryF, [{ email, ...row }]);
    expect(over.status).toBe(422);
    expect((await problemOf(over)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts", code: "limit_exceeded" }),
    ]);
    expect(await contactsWithEmail(layout.directoryF, email)).toBe(0);

    const { [`cap_key_${room}`]: _dropped, ...exactly } = row;
    await resultOf(await bulk(keyAuth("writeC"), layout.directoryF, [{ email, ...exactly }]));
    expect(await prisma.contactAttributeKey.count({ where: { directoryId: layout.directoryF } })).toBe(
      MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT
    );
  });
});

describe("a batch refused before anything is written", () => {
  test(`more than ${V3_CONTACTS_BULK_MAX_ROWS} rows answers 422 limit_exceeded; exactly that many apply`, async () => {
    const rows = Array.from({ length: V3_CONTACTS_BULK_MAX_ROWS + 1 }, () => ({ email: uniqueEmail() }));

    const over = await bulk(keyAuth("writeA"), layout.directoryD, rows);
    expect(over.status).toBe(422);
    expect((await problemOf(over)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts", code: "limit_exceeded" }),
    ]);
    expect(await contactsWithEmail(layout.directoryD, rows[0].email)).toBe(0);

    const exact = await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, rows.slice(1)));
    expect(exact.summary.created).toBe(V3_CONTACTS_BULK_MAX_ROWS);
  });

  test.each([
    [
      "email",
      () => [{ email: "dupe@example.com" }, { email: "other@example.com" }, { email: "dupe@example.com" }],
    ],
    [
      "userId",
      () => [
        { email: uniqueEmail(), userId: "dupe-user" },
        { email: uniqueEmail() },
        { email: uniqueEmail(), userId: "dupe-user" },
      ],
    ],
  ] as const)("a %s repeated across rows answers 422 duplicate_identifier", async (key, rows) => {
    const batch = rows();
    const response = await bulk(keyAuth("writeA"), layout.directoryD, [...batch]);

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: `contacts.2.attributes.${key}`, code: "duplicate_identifier" }),
    ]);
    expect(await contactsWithEmail(layout.directoryD, batch[1].email)).toBe(0);
  });

  test("rows without the matching key, or with an invalid email, answer 422 naming each", async () => {
    const response = await bulk(keyAuth("writeA"), layout.directoryD, [
      { email: uniqueEmail() },
      { plan: "x" },
      { email: "not-an-email" },
    ]);

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts.1.attributes.email", code: "missing_required_field" }),
      expect.objectContaining({ name: "contacts.2.attributes.email" }),
    ]);
  });

  test("a value an existing number key can't store answers 422 at that row", async () => {
    const email = uniqueEmail();
    const response = await bulk(keyAuth("writeA"), layout.directoryD, [
      { email, seats: 1 },
      { email: uniqueEmail(), seats: "many" },
    ]);

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts.1.attributes.seats" }),
    ]);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(0);
  });
});
