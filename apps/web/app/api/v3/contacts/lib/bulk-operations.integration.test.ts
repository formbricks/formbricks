import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { bulkUpsertV3Contacts } from "./bulk-contact-operations";
import { createV3Contact, patchV3Contact } from "./contact-operations";
import { V3_CONTACTS_BULK_MAX_ROWS } from "./limits";
import { ZV3BulkUpsertContactsBody, ZV3CreateContactBody, ZV3PatchContactBody } from "./write-schemas";

/**
 * `PUT /api/v3/contact-directories/{id}/contacts/bulk` (ENG-7746, ADR 0065) against real PostgreSQL and
 * SpiceDB, called the way the route and the MCP tool call it.
 *
 * Layout: workspaces A and B share directory D (matched on email); C has directory F of its own, used by
 * the tests that fill its key cap; G has directory U, matched on userId.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
}));

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "writeG";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

const layout = {
  workspaceA: "",
  workspaceC: "",
  directoryD: "",
  directoryF: "",
  directoryU: "",
  owner: "",
  keys: {} as Record<TKeyName, TKey>,
};

const keyAuth = (name: TKeyName): TV3Authentication => {
  const key = layout.keys[name];
  return {
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: { accessControl: NONE, contactDirectories: NONE },
    workspacePermissions: key.workspaceIds.map((workspaceId) => ({
      workspaceId,
      workspaceName: "W",
      permission: key.permission,
    })),
  } as never;
};

const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

type TAttributes = Record<string, string | number>;

const bulk = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  rows: TAttributes[],
  auditLog?: TV3AuditLog
) =>
  bulkUpsertV3Contacts({
    contactDirectoryId,
    body: ZV3BulkUpsertContactsBody.parse({ contacts: rows.map((attributes) => ({ attributes })) }),
    ...context(auth, auditLog),
  });

type TRow = {
  index: number;
  status: "created" | "updated" | "failed";
  contactId?: string;
  error?: { code: string; attribute: string; detail: string };
};
type TResult = { summary: { created: number; updated: number; failed: number }; rows: TRow[] };
type TProblem = { code: string; invalid_params?: { name: string; code?: string; reason: string }[] };

const resultOf = async (response: Response) => {
  expect(response.status).toBe(200);
  return ((await response.clone().json()) as { data: TResult }).data;
};
const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

let counter = 0;
const uniqueEmail = () => `bulk${++counter}@example.com`;

const valueOf = async (contactId: string, key: string) =>
  (await prisma.contactAttribute.findFirst({
    where: { contactId, attributeKey: { key } },
    select: { value: true, valueNumber: true },
  })) ?? null;

const contactsWithEmail = (directoryId: string, email: string) =>
  prisma.contact.count({
    where: {
      directoryId,
      attributes: { some: { value: email, attributeKey: { key: "email", directoryId } } },
    },
  });

const createKeys = async (
  directoryId: string,
  workspaceId: string,
  keys: [string, "string" | "number"][]
) => {
  for (const [key, dataType] of keys) {
    await prisma.contactAttributeKey.create({ data: { key, name: key, dataType, directoryId, workspaceId } });
  }
};

/** A contact written straight to the tables, for the legacy duplicates no write would create today. */
const insertContact = async (
  directoryId: string,
  workspaceId: string,
  attributes: Record<string, string>,
  createdAt: Date
) => {
  const keys = await prisma.contactAttributeKey.findMany({
    where: { directoryId, key: { in: Object.keys(attributes) } },
  });
  return prisma.contact.create({
    data: {
      directoryId,
      workspaceId,
      createdAt,
      attributes: {
        create: keys.map((key) => ({ attributeKeyId: key.id, value: attributes[key.key] })),
      },
    },
    select: { id: true, updatedAt: true },
  });
};

const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Bulk contacts Org" } });

  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  layout.workspaceA = a.workspaceId;
  layout.directoryD = a.directoryId;
  const workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  layout.workspaceC = c.workspaceId;
  layout.directoryF = c.directoryId;
  const g = await createWorkspaceWithContactDirectory(organization.id, "G");
  layout.directoryU = g.directoryId;
  await prisma.contactDirectory.update({ where: { id: g.directoryId }, data: { matchingKey: "userId" } });

  await createKeys(a.directoryId, a.workspaceId, [
    ["email", "string"],
    ["userId", "string"],
    ["plan", "string"],
    ["seats", "number"],
  ]);
  await createKeys(c.directoryId, c.workspaceId, [["email", "string"]]);
  await createKeys(g.directoryId, g.workspaceId, [
    ["userId", "string"],
    ["email", "string"],
  ]);

  const owner = await prisma.user.create({ data: { email: "owner@bulk-contacts.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });
  layout.owner = owner.id;

  const makeKey = async (label: string, permission: "read" | "write", workspaceIds: string[]) => {
    const key = await prisma.apiKey.create({
      data: {
        hashedKey: `${label}-hash`,
        label,
        organizationId: organization.id,
        organizationAccess: { accessControl: NONE, contactDirectories: NONE },
      },
    });
    for (const workspaceId of workspaceIds) {
      await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission, workspaceId } });
    }
    return { id: key.id, organizationId: organization.id, workspaceIds, permission };
  };
  layout.keys = {
    writeA: await makeKey("write-a", "write", [a.workspaceId]),
    writeB: await makeKey("write-b", "write", [workspaceB]),
    readA: await makeKey("read-a", "read", [a.workspaceId]),
    writeC: await makeKey("write-c", "write", [c.workspaceId]),
    writeG: await makeKey("write-g", "write", [g.workspaceId]),
  };

  await synchronizeAuthzedIntegrationFixture();
};

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who may bulk upsert", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s upserts", async (_label, key) => {
    const result = await resultOf(await bulk(keyAuth(key), layout.directoryD, [{ email: uniqueEmail() }]));
    expect(result.summary).toEqual({ created: 1, updated: 0, failed: 0 });
  });

  test("an Owner session upserts", async () => {
    await resultOf(await bulk(sessionOf(layout.owner), layout.directoryD, [{ email: uniqueEmail() }]));
  });

  test.each([
    ["a read-only API key", "readA"],
    ["an API key on another directory's workspace", "writeC"],
  ] as const)("%s gets 403 and nothing is written", async (_label, key) => {
    const email = uniqueEmail();
    expect(await outcomeOf(await bulk(keyAuth(key), layout.directoryD, [{ email }]))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(0);
  });

  test("without Contacts on the plan, a writer gets 403 and nothing is written", async () => {
    entitlement.contacts = false;
    const email = uniqueEmail();
    expect((await bulk(keyAuth("writeA"), layout.directoryD, [{ email }])).status).toBe(403);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(0);
  });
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

describe("concurrency", () => {
  test("a bulk upsert and a create racing for one email leave one contact with it", async () => {
    const email = uniqueEmail();
    const [bulkResponse, createResponse] = await Promise.all([
      bulk(keyAuth("writeA"), layout.directoryD, [{ email, plan: "bulk" }]),
      createV3Contact({
        contactDirectoryId: layout.directoryD,
        body: ZV3CreateContactBody.parse({ attributes: { email } }),
        ...context(keyAuth("writeB")),
      }),
    ]);

    const { rows } = await resultOf(bulkResponse);
    expect(await contactsWithEmail(layout.directoryD, email)).toBe(1);
    // Either the create went first (the bulk row updates it) or the bulk did (the create is a 409).
    expect([`${rows[0].status}/${createResponse.status}`]).toContainEqual(
      expect.stringMatching(/^(updated\/201|created\/409)$/)
    );
  });

  test("two bulk upserts racing over the same emails leave one contact per email", async () => {
    const emails = [uniqueEmail(), uniqueEmail(), uniqueEmail()];
    const responses = await Promise.all([
      bulk(
        keyAuth("writeA"),
        layout.directoryD,
        emails.map((email) => ({ email, plan: "a" }))
      ),
      bulk(
        keyAuth("writeB"),
        layout.directoryD,
        [...emails].reverse().map((email) => ({ email, plan: "b" }))
      ),
    ]);

    for (const response of responses) await resultOf(response);
    for (const email of emails) expect(await contactsWithEmail(layout.directoryD, email)).toBe(1);
  });
});

describe("the audit", () => {
  test("records the directory and the contacts created and updated, never their values", async () => {
    const existing = uniqueEmail();
    const [{ contactId: updatedId }] = (
      await resultOf(await bulk(keyAuth("writeA"), layout.directoryD, [{ email: existing }]))
    ).rows;
    const auditLog = {} as TV3AuditLog;

    const result = await resultOf(
      await bulk(
        keyAuth("writeA"),
        layout.directoryD,
        [{ email: uniqueEmail() }, { email: existing, plan: "secret-plan" }],
        auditLog
      )
    );

    expect(auditLog).toMatchObject({
      targetId: layout.directoryD,
      newObject: {
        contactDirectoryId: layout.directoryD,
        createdContactIds: [result.rows[0].contactId],
        updatedContactIds: [updatedId],
        failedRows: [],
      },
    });
    expect(auditLog.organizationId).toBeTruthy();
    expect(JSON.stringify(auditLog)).not.toContain("secret-plan");
  });
});
