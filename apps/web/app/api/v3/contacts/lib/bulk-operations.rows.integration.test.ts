import { randomBytes } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  type TAttributes,
  bulk,
  contactsWithEmail,
  context,
  insertContact,
  keyAuth,
  layout,
  problemOf,
  resultOf,
  seed,
  uniqueEmail,
  valueOf,
} from "@/app/api/v3/contacts/lib/__fixtures__/bulk-operations-integration";
import { createV3Contact, patchV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { ZV3CreateContactBody, ZV3PatchContactBody } from "@/app/api/v3/contacts/lib/write-schemas";

/** What each row of a bulk contact upsert does, and how rows match contacts (ENG-7746). */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("what each row does", () => {
  test("creates unmatched rows, updates matched ones, and reports each in order", async () => {
    const existing = uniqueEmail();
    const [first] = (await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email: existing }])))
      .rows;
    const fresh = uniqueEmail();

    const result = await resultOf(
      await bulk(keyAuth("writeA"), layout.directoryD, [
        { email: fresh, plan: "free", seats: 2 },
        { email: existing, plan: "pro" },
      ])
    );

    expect(result.summary).toEqual({ created: 1, updated: 1, failed: 0 });
    expect(result.rows[0]).toMatchObject({ index: 0, status: "created" });
    expect(result.rows[1]).toEqual({ index: 1, status: "updated", contactId: first.contactId });
    const createdId = result.rows[0].contactId!;
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: createdId } })).toMatchObject({
      directoryId: layout.directoryD,
      workspaceId: layout.workspaceA,
    });
    expect(await valueOf(createdId, "seats")).toEqual({ value: "2", valueNumber: 2 });
    expect(await valueOf(first.contactId!, "plan")).toEqual({ value: "pro", valueNumber: null });
  });

  test("an update sets the keys it names and leaves the others; updatedAt moves only on a change", async () => {
    const email = uniqueEmail();
    const [{ contactId }] = (
      await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "free", seats: 1 }]))
    ).rows;
    const before = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });

    await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "free" }]));
    const unchanged = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(unchanged.updatedAt.getTime()).toBe(before.updatedAt.getTime());

    await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "team" }]));
    const changed = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(changed.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(await valueOf(contactId!, "seats")).toEqual({ value: "1", valueNumber: 1 });
    expect(await valueOf(contactId!, "plan")).toMatchObject({ value: "team" });
  });

  test("a bulk change trips a PATCH that expected the contact's earlier updatedAt", async () => {
    const created = await createV3Contact({
      contactDirectoryId: layout.directoryD,
      body: ZV3CreateContactBody.parse({ attributes: { email: uniqueEmail() } }),
      ...context(keyAuth("writeA")),
    });
    const contact = ((await created.json()) as { data: { id: string; email: string; updatedAt: string } })
      .data;

    await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email: contact.email, plan: "x" }]));

    const stale = await patchV3Contact({
      contactDirectoryId: layout.directoryD,
      contactId: contact.id,
      body: ZV3PatchContactBody.parse({ attributes: { plan: "y" }, expectedUpdatedAt: contact.updatedAt }),
      ...context(keyAuth("writeA")),
    });
    expect(stale.status).toBe(409);
  });

  test("is idempotent: the same rows again are all updated and change nothing", async () => {
    const rows: TAttributes[] = [{ email: uniqueEmail(), plan: "a" }, { email: uniqueEmail() }];
    const first = await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, rows));
    const second = await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, rows));

    expect(second.summary).toEqual({ created: 0, updated: 2, failed: 0 });
    expect(second.rows.map((row) => row.contactId)).toEqual(first.rows.map((row) => row.contactId));
  });

  test("a row taking a userId another contact holds fails alone; the others apply", async () => {
    const holder = uniqueEmail();
    await resultOf(
      await bulk(keyAuth("writeA"), layout.directoryD, [{ email: holder, userId: "held-user" }])
    );
    const taker = uniqueEmail();
    const other = uniqueEmail();

    const result = await resultOf(
      await bulk(keyAuth("writeA"), layout.directoryD, [
        { email: taker, userId: "held-user" },
        { email: other },
      ])
    );

    expect(result.summary).toEqual({ created: 1, updated: 0, failed: 1 });
    expect(result.rows[0]).toEqual({
      index: 0,
      status: "failed",
      error: {
        code: "contact_attribute_value_taken",
        attribute: "userId",
        detail: "Another contact in this contact directory already has this userId.",
      },
    });
    expect(await contactsWithEmail(layout.directoryD, taker)).toBe(0);
    expect(await contactsWithEmail(layout.directoryD, other)).toBe(1);
  });
});

describe("matching follows the v2 rules", () => {
  test("of several contacts with the email, the one with the row's userId is updated", async () => {
    const email = uniqueEmail();
    await insertContact(
      layout.directoryD,
      layout.workspaceA,
      { email, userId: "m-old" },
      new Date("2024-01-01")
    );
    const same = await insertContact(
      layout.directoryD,
      layout.workspaceA,
      { email, userId: "m-same" },
      new Date("2024-02-01")
    );

    const result = await resultOf(
      await bulk(keyAuth("writeA"), layout.directoryD, [{ email, userId: "m-same", plan: "pro" }])
    );
    expect(result.rows[0]).toEqual({ index: 0, status: "updated", contactId: same.id });
  });

  test("without a userId match, the oldest is updated", async () => {
    const email = uniqueEmail();
    const oldest = await insertContact(
      layout.directoryD,
      layout.workspaceA,
      { email },
      new Date("2024-01-01")
    );
    await insertContact(layout.directoryD, layout.workspaceA, { email }, new Date("2024-03-01"));

    const result = await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "pro" }]));
    expect(result.rows[0]).toEqual({ index: 0, status: "updated", contactId: oldest.id });
  });

  test("a userId directory matches and requires userId", async () => {
    const created = await resultOf(await bulk(keyAuth("writeG"), layout.directoryU, [{ userId: "u-match" }]));
    const again = await resultOf(
      await bulk(keyAuth("writeG"), layout.directoryU, [{ userId: "u-match", email: uniqueEmail() }])
    );
    expect(again.rows[0]).toEqual({ index: 0, status: "updated", contactId: created.rows[0].contactId });

    const missing = await bulk(keyAuth("writeG"), layout.directoryU, [{ email: uniqueEmail() }]);
    expect(missing.status).toBe(422);
    expect((await problemOf(missing)).invalid_params).toEqual([
      expect.objectContaining({ name: "contacts.0.attributes.userId", code: "missing_required_field" }),
    ]);
  });
});

// ENG-1744: a long incompressible value overflowed the `(attributeKeyId, value)` index and failed the whole
// batch. A custom value is stored cut to 500 characters; the row and the batch's other rows still go through.
describe("values past the 500-character cap", () => {
  test("accepts a matched contact's legacy userId and refuses a change past the cap", async () => {
    const email = uniqueEmail();
    const userId = "x".repeat(501);
    const { id } = await insertContact(layout.directoryD, layout.workspaceA, { email, userId }, new Date());

    const updated = await bulk(keyAuth("writeA"), layout.directoryD, [{ email, userId, plan: "paid" }]);
    expect((await resultOf(updated)).rows[0]).toMatchObject({ status: "updated", contactId: id });
    expect(await valueOf(id, "userId")).toMatchObject({ value: userId });
    expect(await valueOf(id, "plan")).toMatchObject({ value: "paid" });

    const changed = await bulk(keyAuth("writeA"), layout.directoryD, [{ email, userId: userId + "y" }]);
    expect(changed.status).toBe(400);
    expect((await problemOf(changed)).invalid_params).toMatchObject([
      { name: "contacts.0.attributes.userId", reason: "userId must be at most 500 characters" },
    ]);
    expect(await valueOf(id, "userId")).toMatchObject({ value: userId });
  });

  test("a 9,000-character incompressible value is stored truncated, with the rest of the batch", async () => {
    const token = randomBytes(4500).toString("hex");
    const [first, second] = [uniqueEmail(), uniqueEmail()];

    const result = await resultOf(
      await bulk(keyAuth("writeA"), layout.directoryD, [
        { email: first, plan: token },
        { email: second, plan: "pro" },
      ])
    );

    expect(result.summary).toEqual({ created: 2, updated: 0, failed: 0 });
    expect(await valueOf(result.rows[0].contactId!, "plan")).toEqual({
      value: token.slice(0, 500),
      valueNumber: null,
    });
    expect(await valueOf(result.rows[1].contactId!, "plan")).toEqual({ value: "pro", valueNumber: null });
  });
});
