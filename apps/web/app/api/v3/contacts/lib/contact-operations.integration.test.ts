import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { createDirectoryContact } from "@/modules/ee/contacts/lib/directory-contact-writes";
import { createV3Contact, deleteV3Contact, getV3Contact, patchV3Contact } from "./contact-operations";
import { ZV3CreateContactBody, ZV3PatchContactBody } from "./write-schemas";

/**
 * The v3 single-contact operations (ENG-7746, ADR 0065) against real PostgreSQL and SpiceDB, called the
 * way the routes and the MCP tools call them.
 *
 * Layout: workspaces A and B share directory D (matched on email); C has directory F of its own; G has
 * directory U, matched on userId; the foreign organization has its own workspace and directory.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
}));

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "writeG" | "foreign";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

const layout = {
  workspaceA: "",
  workspaceB: "",
  workspaceC: "",
  workspaceG: "",
  directoryD: "",
  directoryF: "",
  directoryU: "",
  foreignDirectory: "",
  owner: "",
  keys: {} as Record<TKeyName, TKey>,
};

const apiKeyAuth = (key: TKey): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: { accessControl: NONE, contactDirectories: NONE },
    workspacePermissions: key.workspaceIds.map((workspaceId) => ({
      workspaceId,
      workspaceName: "W",
      permission: key.permission,
    })),
  }) as never;

const keyAuth = (name: TKeyName) => apiKeyAuth(layout.keys[name]);

const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

const create = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  attributes: Record<string, string | number>,
  auditLog?: TV3AuditLog
) =>
  createV3Contact({
    contactDirectoryId,
    body: ZV3CreateContactBody.parse({ attributes }),
    ...context(auth, auditLog),
  });

const patch = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  contactId: string,
  body: { attributes: Record<string, string | number | null>; expectedUpdatedAt?: string },
  auditLog?: TV3AuditLog
) =>
  patchV3Contact({
    contactDirectoryId,
    contactId,
    body: ZV3PatchContactBody.parse(body),
    ...context(auth, auditLog),
  });

type TContactBody = {
  data: {
    id: string;
    updatedAt: string;
    email: string | null;
    userId: string | null;
    firstName: string | null;
    attributes: { key: string; value: string }[];
  };
};

type TProblem = {
  code: string;
  invalid_params?: { name: string; code?: string }[];
  details?: Record<string, unknown>;
};

const dataOf = async (response: Response) => ((await response.clone().json()) as TContactBody).data;
const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

let counter = 0;
const uniqueEmail = () => `person${++counter}@example.com`;

const createKeys = async (
  directoryId: string,
  workspaceId: string,
  keys: [string, "string" | "number"][]
) => {
  for (const [key, dataType] of keys) {
    await prisma.contactAttributeKey.create({
      data: { key, name: key, dataType, directoryId, workspaceId },
    });
  }
};

const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Contact writes Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });

  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  layout.workspaceA = a.workspaceId;
  layout.directoryD = a.directoryId;
  layout.workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  layout.workspaceC = c.workspaceId;
  layout.directoryF = c.directoryId;
  const g = await createWorkspaceWithContactDirectory(organization.id, "G");
  layout.workspaceG = g.workspaceId;
  layout.directoryU = g.directoryId;
  await prisma.contactDirectory.update({ where: { id: g.directoryId }, data: { matchingKey: "userId" } });
  const foreignWorkspace = await createWorkspaceWithContactDirectory(foreign.id, "Foreign");
  layout.foreignDirectory = foreignWorkspace.directoryId;

  await createKeys(a.directoryId, a.workspaceId, [
    ["email", "string"],
    ["userId", "string"],
    ["firstName", "string"],
    ["plan", "string"],
    ["seats", "number"],
  ]);
  await createKeys(c.directoryId, c.workspaceId, [
    ["email", "string"],
    ["seats", "number"],
  ]);
  await createKeys(g.directoryId, g.workspaceId, [
    ["userId", "string"],
    ["email", "string"],
  ]);
  await createKeys(foreignWorkspace.directoryId, foreignWorkspace.workspaceId, [["email", "string"]]);

  const owner = await prisma.user.create({ data: { email: "owner@contact-writes.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });
  layout.owner = owner.id;

  const makeKey = async (
    label: string,
    permission: "read" | "write",
    workspaceIds: string[],
    organizationId = organization.id
  ): Promise<TKey> => {
    const key = await prisma.apiKey.create({
      data: {
        hashedKey: `${label}-hash`,
        label,
        organizationId,
        organizationAccess: { accessControl: NONE, contactDirectories: NONE },
      },
    });
    for (const workspaceId of workspaceIds) {
      await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission, workspaceId } });
    }
    return { id: key.id, organizationId, workspaceIds, permission };
  };
  layout.keys = {
    writeA: await makeKey("write-a", "write", [a.workspaceId]),
    writeB: await makeKey("write-b", "write", [layout.workspaceB]),
    readA: await makeKey("read-a", "read", [a.workspaceId]),
    writeC: await makeKey("write-c", "write", [c.workspaceId]),
    writeG: await makeKey("write-g", "write", [g.workspaceId]),
    foreign: await makeKey("foreign", "write", [foreignWorkspace.workspaceId], foreign.id),
  };

  await synchronizeAuthzedIntegrationFixture();
};

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who writes a contact directory's contacts", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s creates, reads and updates a contact", async (_label, key) => {
    const created = await create(keyAuth(key), layout.directoryD, { email: uniqueEmail() });
    expect(created.status).toBe(201);
    const { id } = await dataOf(created);

    expect(
      (await getV3Contact({ contactDirectoryId: layout.directoryD, contactId: id, ...context(keyAuth(key)) }))
        .status
    ).toBe(200);
    expect((await patch(keyAuth(key), layout.directoryD, id, { attributes: { plan: "pro" } })).status).toBe(
      200
    );
  });

  test("an Owner session writes", async () => {
    const created = await create(sessionOf(layout.owner), layout.directoryD, { email: uniqueEmail() });
    expect(created.status).toBe(201);
  });

  test("a read-only API key reads a contact but every write answers 403", async () => {
    const { id } = await dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail() }));
    const reader = keyAuth("readA");

    expect(
      (await getV3Contact({ contactDirectoryId: layout.directoryD, contactId: id, ...context(reader) }))
        .status
    ).toBe(200);
    expect(await outcomeOf(await create(reader, layout.directoryD, { email: uniqueEmail() }))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(
      await outcomeOf(await patch(reader, layout.directoryD, id, { attributes: { plan: "x" } }))
    ).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(
      await outcomeOf(
        await deleteV3Contact({ contactDirectoryId: layout.directoryD, contactId: id, ...context(reader) })
      )
    ).toEqual({ status: 403, code: "forbidden" });
  });

  test.each([
    ["an API key on another directory's workspace", "writeC"],
    ["an API key of another organization", "foreign"],
  ] as const)("%s gets 403 on every operation", async (_label, key) => {
    const { id } = await dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail() }));
    const auth = keyAuth(key);
    const address = { contactDirectoryId: layout.directoryD, contactId: id };

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { email: uniqueEmail() }).then(outcomeOf),
      getV3Contact({ ...address, ...context(auth) }).then(outcomeOf),
      patch(auth, layout.directoryD, id, { attributes: { plan: "x" } }).then(outcomeOf),
      deleteV3Contact({ ...address, ...context(auth) }).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" })));
  });

  test("a contact of another directory answers 403 through a directory the caller reaches", async () => {
    const { id } = await dataOf(await create(keyAuth("writeC"), layout.directoryF, { email: uniqueEmail() }));
    const auth = keyAuth("writeA");
    const address = { contactDirectoryId: layout.directoryD, contactId: id };

    expect((await getV3Contact({ ...address, ...context(auth) })).status).toBe(403);
    expect((await patch(auth, layout.directoryD, id, { attributes: { plan: "x" } })).status).toBe(403);
    expect((await deleteV3Contact({ ...address, ...context(auth) })).status).toBe(403);
    expect(await prisma.contact.findUnique({ where: { id } })).not.toBeNull();
  });

  test("an unknown contact answers 403", async () => {
    const response = await getV3Contact({
      contactDirectoryId: layout.directoryD,
      contactId: "clunknown0000000000000000",
      ...context(keyAuth("writeA")),
    });
    expect(response.status).toBe(403);
  });

  test("without Contacts on the plan, a writer gets 403 and nothing is written", async () => {
    entitlement.contacts = false;
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, { email });

    expect(response.status).toBe(403);
    expect(
      await prisma.contactAttribute.count({ where: { value: email, attributeKey: { key: "email" } } })
    ).toBe(0);
  });
});

describe("creating a contact", () => {
  test("stores typed columns and answers the contact with a Location", async () => {
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, {
      email,
      firstName: "Ada",
      seats: 3,
    });

    expect(response.status).toBe(201);
    const contact = await dataOf(response);
    expect(response.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${layout.directoryD}/contacts/${contact.id}`
    );
    expect(contact).toMatchObject({ email, firstName: "Ada", userId: null });
    const seats = await prisma.contactAttribute.findFirst({
      where: { contactId: contact.id, attributeKey: { key: "seats" } },
      select: { value: true, valueNumber: true },
    });
    expect(seats).toEqual({ value: "3", valueNumber: 3 });
    const row = await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } });
    expect(row).toMatchObject({ directoryId: layout.directoryD, workspaceId: layout.workspaceA });
  });

  test("without the matching key's value answers 422 at that attribute", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, { firstName: "Nobody" });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "attributes.email", code: "missing_required_field" }),
    ]);
  });

  test("a userId directory requires userId, not email", async () => {
    const missing = await create(keyAuth("writeG"), layout.directoryU, { email: uniqueEmail() });
    expect(missing.status).toBe(422);
    expect((await problemOf(missing)).invalid_params?.[0]?.name).toBe("attributes.userId");

    const created = await create(keyAuth("writeG"), layout.directoryU, { userId: "user-1" });
    expect(created.status).toBe(201);
    expect((await dataOf(created)).userId).toBe("user-1");
  });

  test("an invalid email answers 422", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, { email: "not-an-email" });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]?.name).toBe("attributes.email");
  });

  test("an unknown key answers 422 and creates neither the key nor the contact", async () => {
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, { email, favouriteColour: "blue" });

    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "attributes.favouriteColour", code: "invalid_reference" }),
    ]);
    expect(await prisma.contactAttributeKey.count({ where: { key: "favouriteColour" } })).toBe(0);
    expect(await prisma.contactAttribute.count({ where: { value: email } })).toBe(0);
  });

  test("a value of the wrong type answers 422", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, {
      email: uniqueEmail(),
      seats: "many",
    });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]?.name).toBe("attributes.seats");
  });

  test.each([
    ["email", () => ({ email: "taken@example.com" }), () => ({ email: "taken@example.com" })],
    [
      "userId",
      () => ({ email: "first-holder@example.com", userId: "taken-user" }),
      () => ({ email: "second-holder@example.com", userId: "taken-user" }),
    ],
  ] as const)("a %s another contact holds answers 409 naming it", async (attribute, first, second) => {
    expect((await create(keyAuth("writeA"), layout.directoryD, first())).status).toBe(201);

    const response = await create(keyAuth("writeB"), layout.directoryD, second());

    expect(response.status).toBe(409);
    expect(await problemOf(response)).toMatchObject({
      code: "contact_attribute_value_taken",
      details: { attribute },
    });
  });

  test("the same email in another directory is not a conflict", async () => {
    const email = uniqueEmail();
    expect((await create(keyAuth("writeA"), layout.directoryD, { email })).status).toBe(201);
    expect((await create(keyAuth("writeC"), layout.directoryF, { email })).status).toBe(201);
  });

  test("two concurrent creates with the same email: one is created, the other answers 409", async () => {
    const email = uniqueEmail();
    const outcomes = await Promise.all([
      create(keyAuth("writeA"), layout.directoryD, { email }),
      create(keyAuth("writeB"), layout.directoryD, { email }),
    ]);

    expect(outcomes.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(
      await prisma.contactAttribute.count({
        where: { value: email, attributeKey: { key: "email", directoryId: layout.directoryD } },
      })
    ).toBe(1);
  });

  test("is audited with the contact as stored", async () => {
    const auditLog = {} as TV3AuditLog;
    const email = uniqueEmail();
    const response = await create(keyAuth("writeA"), layout.directoryD, { email }, auditLog);
    const contact = await dataOf(response);

    expect(auditLog).toMatchObject({ targetId: contact.id, newObject: expect.objectContaining({ email }) });
    expect(auditLog.organizationId).toBeTruthy();
  });
});

describe("updating a contact", () => {
  const seedContact = async (attributes: Record<string, string | number> = {}) =>
    dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail(), ...attributes }));

  test("merges: sent keys are set, null removes, others stay, and updatedAt moves", async () => {
    const before = await seedContact({ firstName: "Ada", plan: "free" });

    const response = await patch(keyAuth("writeA"), layout.directoryD, before.id, {
      attributes: { plan: "pro", firstName: null, seats: 5 },
    });

    expect(response.status).toBe(200);
    const after = await dataOf(response);
    expect(after.email).toBe(before.email);
    expect(after.firstName).toBeNull();
    expect(after.attributes.map(({ key, value }) => [key, value])).toEqual([
      ["email", before.email],
      ["plan", "pro"],
      ["seats", "5"],
    ]);
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(new Date(before.updatedAt).getTime());
  });

  test("removing or emptying the matching key's value answers 422 and changes nothing", async () => {
    const contact = await seedContact();

    for (const email of [null, ""]) {
      const response = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
        attributes: { email },
      });
      expect(response.status).toBe(422);
    }
    expect(
      (
        await getV3Contact({
          contactDirectoryId: layout.directoryD,
          contactId: contact.id,
          ...context(keyAuth("readA")),
        }).then(dataOf)
      ).email
    ).toBe(contact.email);
  });

  test("another contact's email answers 409 naming it; its own email is not a conflict", async () => {
    const holder = await seedContact();
    const contact = await seedContact();

    const taken = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { email: holder.email! },
    });
    expect(taken.status).toBe(409);
    expect(await problemOf(taken)).toMatchObject({
      code: "contact_attribute_value_taken",
      details: { attribute: "email" },
    });

    const own = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { email: contact.email! },
    });
    expect(own.status).toBe(200);
  });

  test("a stale expectedUpdatedAt answers 409 with both timestamps; the current one goes through", async () => {
    const contact = await seedContact();
    const moved = await dataOf(
      await patch(keyAuth("writeA"), layout.directoryD, contact.id, { attributes: { plan: "a" } })
    );

    const stale = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: "b" },
      expectedUpdatedAt: contact.updatedAt,
    });
    expect(stale.status).toBe(409);
    expect(await problemOf(stale)).toMatchObject({
      code: "conflict",
      details: { expectedUpdatedAt: contact.updatedAt, currentUpdatedAt: moved.updatedAt },
    });

    const current = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { plan: "b" },
      expectedUpdatedAt: moved.updatedAt,
    });
    expect(current.status).toBe(200);
  });

  test("an unknown key answers 422", async () => {
    const contact = await seedContact();
    const response = await patch(keyAuth("writeA"), layout.directoryD, contact.id, {
      attributes: { favouriteColour: "blue" },
    });
    expect(response.status).toBe(422);
  });

  test("is audited with the contact before and after", async () => {
    const contact = await seedContact({ plan: "free" });
    const auditLog = {} as TV3AuditLog;

    await patch(keyAuth("writeA"), layout.directoryD, contact.id, { attributes: { plan: "pro" } }, auditLog);

    expect(auditLog).toMatchObject({
      targetId: contact.id,
      oldObject: expect.objectContaining({
        attributes: expect.arrayContaining([expect.objectContaining({ key: "plan", value: "free" })]),
      }),
      newObject: expect.objectContaining({
        attributes: expect.arrayContaining([expect.objectContaining({ key: "plan", value: "pro" })]),
      }),
    });
  });
});

describe("deleting a contact", () => {
  test("in a directory only one workspace uses: 204, audited, gone", async () => {
    const { id } = await dataOf(await create(keyAuth("writeC"), layout.directoryF, { email: uniqueEmail() }));
    const auditLog = {} as TV3AuditLog;

    const response = await deleteV3Contact({
      contactDirectoryId: layout.directoryF,
      contactId: id,
      ...context(keyAuth("writeC"), auditLog),
    });

    expect(response.status).toBe(204);
    expect(auditLog).toMatchObject({ targetId: id, oldObject: expect.objectContaining({ id }) });
    expect(await prisma.contact.findUnique({ where: { id } })).toBeNull();
  });

  test("is audited with the contact as the delete found it under its lock", async () => {
    const { id } = await dataOf(
      await create(keyAuth("writeC"), layout.directoryF, { email: uniqueEmail(), seats: 1 })
    );
    const auditLog = {} as TV3AuditLog;
    let deletion: Promise<Response> | undefined;

    // A write holding the contact changes it; the delete, started meanwhile, must audit what it removed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ${id} FOR UPDATE`;
        await tx.contactAttribute.updateMany({
          where: { contactId: id, attributeKey: { key: "seats" } },
          data: { value: "2", valueNumber: 2 },
        });
        deletion = deleteV3Contact({
          contactDirectoryId: layout.directoryF,
          contactId: id,
          ...context(keyAuth("writeC"), auditLog),
        });
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await deletion)?.status).toBe(204);
    expect(auditLog.oldObject).toMatchObject({
      attributes: expect.arrayContaining([expect.objectContaining({ key: "seats", value: "2" })]),
    });
  });

  test("in a directory another workspace uses: 409 contact_in_shared_directory, kept", async () => {
    const { id } = await dataOf(await create(keyAuth("writeA"), layout.directoryD, { email: uniqueEmail() }));

    const response = await deleteV3Contact({
      contactDirectoryId: layout.directoryD,
      contactId: id,
      ...context(keyAuth("writeA")),
    });

    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_in_shared_directory" });
    expect(await prisma.contact.findUnique({ where: { id } })).not.toBeNull();
  });
});

describe("the v2 create's lenient typing (shared write, mode lenient)", () => {
  test("coerces a numeric string onto a number key's typed column", async () => {
    const result = await createDirectoryContact({
      directory: { id: layout.directoryF, matchingKey: "email" },
      workspaceId: layout.workspaceC,
      attributes: { email: uniqueEmail(), seats: "42" },
      mode: "lenient",
      read: async (_tx, contactId) => contactId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const seats = await prisma.contactAttribute.findFirst({
      where: { contactId: result.data, attributeKey: { key: "seats" } },
      select: { value: true, valueNumber: true },
    });
    expect(seats).toEqual({ value: "42", valueNumber: 42 });
  });
});
