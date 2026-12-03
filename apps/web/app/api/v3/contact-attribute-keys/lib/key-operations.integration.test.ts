import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { createV3Segment, patchV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3CreateSegmentBody, ZV3PatchSegmentBody } from "@/app/api/v3/segments/lib/write-schemas";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import {
  ContactAttributeKeyInUseError,
  deleteContactAttributeKey,
} from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { lockDirectoryAttributeKeys } from "@/modules/ee/contacts/segments/lib/attribute-key-use";
import {
  createV3ContactAttributeKey,
  deleteV3ContactAttributeKey,
  getV3ContactAttributeKey,
  patchV3ContactAttributeKey,
} from "./key-operations";
import { ZV3CreateContactAttributeKeyBody, ZV3PatchContactAttributeKeyBody } from "./write-schemas";

/**
 * The v3 single attribute key operations (ENG-7746, ADR 0065) against real PostgreSQL and SpiceDB, called
 * the way the routes and the MCP tools call them, and the in-use guard on a key delete racing a segment
 * write that adds the key.
 *
 * Layout: workspaces A and B share directory D; C has directory F of its own; the foreign organization has
 * its own workspace and directory.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
}));

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "foreign";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

const layout = {
  organizationId: "",
  workspaceA: "",
  workspaceB: "",
  workspaceC: "",
  directoryD: "",
  directoryF: "",
  foreignDirectory: "",
  owner: "",
  emailKeyD: "",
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

let counter = 0;
const uniqueKey = () => `attr_${++counter}`;

const create = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  body: Record<string, unknown>,
  auditLog?: TV3AuditLog
) =>
  createV3ContactAttributeKey({
    contactDirectoryId,
    body: ZV3CreateContactAttributeKeyBody.parse(body),
    ...context(auth, auditLog),
  });

const get = (auth: TV3Authentication, contactDirectoryId: string, contactAttributeKeyId: string) =>
  getV3ContactAttributeKey({ contactDirectoryId, contactAttributeKeyId, ...context(auth) });

const patch = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  contactAttributeKeyId: string,
  body: Record<string, unknown>,
  auditLog?: TV3AuditLog
) =>
  patchV3ContactAttributeKey({
    contactDirectoryId,
    contactAttributeKeyId,
    body: ZV3PatchContactAttributeKeyBody.parse(body),
    ...context(auth, auditLog),
  });

const remove = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  contactAttributeKeyId: string,
  auditLog?: TV3AuditLog
) => deleteV3ContactAttributeKey({ contactDirectoryId, contactAttributeKeyId, ...context(auth, auditLog) });

type TKeyBody = {
  data: {
    id: string;
    key: string;
    name: string | null;
    description: string | null;
    type: string;
    dataType: string;
    updatedAt: string;
  };
};

type TProblem = {
  code: string;
  invalid_params?: { name: string; code?: string }[];
  details?: Record<string, unknown>;
};

const dataOf = async (response: Response) => ((await response.clone().json()) as TKeyBody).data;
const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

/** A custom key of directory D made by workspace A, straight in the database. */
const insertKey = async (directoryId = layout.directoryD, workspaceId = layout.workspaceA) =>
  prisma.contactAttributeKey.create({
    data: { key: uniqueKey(), name: "Plan", directoryId, workspaceId, type: "custom" },
    select: { id: true, key: true, updatedAt: true },
  });

const attributeFilter = (key: string) => ({
  id: createId(),
  connector: null,
  resource: {
    id: createId(),
    root: { type: "attribute", contactAttributeKey: key },
    qualifier: { operator: "equals" },
    value: "pro",
  },
});

/** The same filter, one group deep: the guard matches anywhere in the tree. */
const groupedAttributeFilter = (key: string) => ({
  id: createId(),
  connector: null,
  resource: [attributeFilter(key)],
});

const insertSegment = async (
  filters: unknown[],
  extra: { isPrivate?: boolean; title?: string; workspaceId?: string } = {}
) =>
  (
    await prisma.segment.create({
      data: {
        title: extra.title ?? `Segment ${++counter}`,
        isPrivate: extra.isPrivate ?? false,
        workspaceId: extra.workspaceId ?? layout.workspaceA,
        directoryId: layout.directoryD,
        filters: filters as TBaseFilters,
      },
      select: { id: true },
    })
  ).id;

const createSegment = (auth: TV3Authentication, key: string) =>
  createV3Segment({
    contactDirectoryId: layout.directoryD,
    body: ZV3CreateSegmentBody.parse({ title: `Segment ${++counter}`, filters: [attributeFilter(key)] }),
    ...context(auth),
  });

/**
 * Block until Postgres reports a lock request that has not been granted: the operation under test is
 * genuinely waiting on the row the test's own transaction holds (see attributes.integration.test.ts).
 */
const waitForBlockedLock = async (timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [{ blocked }] = await prisma.$queryRaw<Array<{ blocked: number }>>`
      SELECT count(*)::int AS blocked FROM pg_locks WHERE NOT granted
    `;
    if (blocked > 0) return;
    if (Date.now() > deadline) throw new Error("timed out waiting for a blocked lock");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

const createGate = (): { wait: Promise<void>; open: () => void } => {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  return { wait, open };
};

const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Attribute key writes Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  layout.organizationId = organization.id;

  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  layout.workspaceA = a.workspaceId;
  layout.directoryD = a.directoryId;
  layout.workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  layout.workspaceC = c.workspaceId;
  layout.directoryF = c.directoryId;
  const foreignWorkspace = await createWorkspaceWithContactDirectory(foreign.id, "Foreign");
  layout.foreignDirectory = foreignWorkspace.directoryId;

  const email = await prisma.contactAttributeKey.create({
    data: {
      key: "email",
      name: "Email",
      type: "default",
      isUnique: true,
      directoryId: a.directoryId,
      workspaceId: a.workspaceId,
    },
  });
  layout.emailKeyD = email.id;

  const owner = await prisma.user.create({ data: { email: "owner@key-writes.test", name: "Owner" } });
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
    foreign: await makeKey("foreign", "write", [foreignWorkspace.workspaceId], foreign.id),
  };

  await synchronizeAuthzedIntegrationFixture();
};

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who writes a contact directory's attribute keys", () => {
  test.each([
    ["an API key with write on A", "writeA"],
    ["an API key with write on B only, the directory's other workspace", "writeB"],
  ] as const)("%s creates, reads, updates and deletes a key", async (_label, name) => {
    const auth = keyAuth(name);
    const created = await create(auth, layout.directoryD, { key: uniqueKey(), name: "Plan" });
    expect(created.status).toBe(201);
    const { id } = await dataOf(created);
    expect(created.headers.get("Location")).toBe(
      `/api/v3/contact-directories/${layout.directoryD}/contact-attribute-keys/${id}`
    );

    expect((await get(auth, layout.directoryD, id)).status).toBe(200);
    expect((await patch(auth, layout.directoryD, id, { name: "Plan tier" })).status).toBe(200);
    expect((await remove(auth, layout.directoryD, id)).status).toBe(204);
    expect(await prisma.contactAttributeKey.findUnique({ where: { id } })).toBeNull();
  });

  test("an Owner session creates", async () => {
    const response = await create(sessionOf(layout.owner), layout.directoryD, { key: uniqueKey() });
    expect(response.status).toBe(201);
    expect((await dataOf(response)).dataType).toBe("string");
  });

  test("a read-only API key reads a key but every write answers 403", async () => {
    const key = await insertKey();
    const reader = keyAuth("readA");

    expect((await get(reader, layout.directoryD, key.id)).status).toBe(200);
    const outcomes = await Promise.all([
      create(reader, layout.directoryD, { key: uniqueKey() }).then(outcomeOf),
      patch(reader, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(reader, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => ({ status: 403, code: "forbidden" })));
  });

  test.each([
    ["an API key on another directory's workspace", "writeC"],
    ["an API key of another organization", "foreign"],
  ] as const)("%s gets 403 on every operation", async (_label, name) => {
    const key = await insertKey();
    const auth = keyAuth(name);

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { key: uniqueKey() }).then(outcomeOf),
      get(auth, layout.directoryD, key.id).then(outcomeOf),
      patch(auth, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(auth, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 4 }, () => ({ status: 403, code: "forbidden" })));
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("a key of another directory answers 403 through a directory the caller reaches", async () => {
    const key = await insertKey(layout.directoryF, layout.workspaceC);
    const auth = keyAuth("writeA");

    const outcomes = await Promise.all([
      get(auth, layout.directoryD, key.id).then(outcomeOf),
      patch(auth, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(auth, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes).toEqual(Array.from({ length: 3 }, () => ({ status: 403, code: "forbidden" })));
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("an unknown key answers 403", async () => {
    expect(await outcomeOf(await get(keyAuth("writeA"), layout.directoryD, createId()))).toEqual({
      status: 403,
      code: "forbidden",
    });
  });

  test("without the Contacts licence every operation answers 403", async () => {
    const key = await insertKey();
    entitlement.contacts = false;
    const auth = keyAuth("writeA");

    const outcomes = await Promise.all([
      create(auth, layout.directoryD, { key: uniqueKey() }).then(outcomeOf),
      get(auth, layout.directoryD, key.id).then(outcomeOf),
      patch(auth, layout.directoryD, key.id, { name: "x" }).then(outcomeOf),
      remove(auth, layout.directoryD, key.id).then(outcomeOf),
    ]);
    expect(outcomes.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
  });
});

describe("creating an attribute key", () => {
  test("a key the directory has answers 409, whichever workspace made it", async () => {
    const existing = await insertKey();
    const response = await create(keyAuth("writeB"), layout.directoryD, { key: existing.key });
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_attribute_key_taken" });
  });

  test("the same key in another directory is fine", async () => {
    const existing = await insertKey();
    expect((await create(keyAuth("writeC"), layout.directoryF, { key: existing.key })).status).toBe(201);
  });

  test("a key reserved for a future default attribute answers 422 on key", async () => {
    const response = await create(keyAuth("writeA"), layout.directoryD, { key: "first_name" });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.map(({ name }) => name)).toEqual(["key"]);
  });

  test("one key past the directory's cap answers 422 limit_exceeded", async () => {
    const organization = await prisma.organization.create({ data: { name: "Cap Org" } });
    const full = await createWorkspaceWithContactDirectory(organization.id, "Full");
    await prisma.contactAttributeKey.createMany({
      data: Array.from({ length: MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT }, (_, index) => ({
        key: `cap_${index}`,
        directoryId: full.directoryId,
        workspaceId: full.workspaceId,
      })),
    });
    const owner = await prisma.user.create({ data: { email: "cap-owner@key-writes.test", name: "Cap" } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
    });
    await synchronizeAuthzedIntegrationFixture();

    const response = await create(sessionOf(owner.id), full.directoryId, { key: uniqueKey() });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "key", code: "limit_exceeded" }),
    ]);
    expect(await prisma.contactAttributeKey.count({ where: { directoryId: full.directoryId } })).toBe(
      MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT
    );
  });

  test("audits the key as stored", async () => {
    const auditLog = {} as TV3AuditLog;
    const response = await create(
      keyAuth("writeA"),
      layout.directoryD,
      { key: uniqueKey(), description: "Billing plan", dataType: "number" },
      auditLog
    );
    const data = await dataOf(response);
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: data.id,
      newObject: expect.objectContaining({ id: data.id, dataType: "number", description: "Billing plan" }),
    });
  });
});

describe("updating an attribute key", () => {
  test("changes the name and clears the description with null", async () => {
    const key = await insertKey();
    await prisma.contactAttributeKey.update({ where: { id: key.id }, data: { description: "Old" } });
    const auditLog = {} as TV3AuditLog;

    const response = await patch(
      keyAuth("writeA"),
      layout.directoryD,
      key.id,
      { name: "Renamed", description: null },
      auditLog
    );
    expect(response.status).toBe(200);
    expect(await dataOf(response)).toMatchObject({ name: "Renamed", description: null });
    expect(auditLog).toMatchObject({
      oldObject: expect.objectContaining({ name: "Plan", description: "Old" }),
      newObject: expect.objectContaining({ name: "Renamed", description: null }),
    });
  });

  test.each([
    ["key", { key: "other_key" }],
    ["dataType", { dataType: "number" }],
  ])("a change to %s answers 422 read_only_field", async (field, body) => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, body);
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params).toEqual([
      expect.objectContaining({ name: field, code: "read_only_field" }),
    ]);
  });

  test("echoing the key and dataType back is a no-op", async () => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, {
      key: key.key,
      dataType: "string",
    });
    expect(response.status).toBe(200);
    expect((await dataOf(response)).updatedAt).toBe(key.updatedAt.toISOString());
  });

  test("a change to a default key answers 422 read_only_field", async () => {
    const response = await patch(keyAuth("writeA"), layout.directoryD, layout.emailKeyD, { name: "Mail" });
    expect(response.status).toBe(422);
    expect((await problemOf(response)).invalid_params?.[0]).toMatchObject({ code: "read_only_field" });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: layout.emailKeyD } })).toMatchObject({
      name: "Email",
    });
  });

  test("a stale expectedUpdatedAt answers 409 and changes nothing", async () => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, {
      name: "Renamed",
      expectedUpdatedAt: new Date(key.updatedAt.getTime() - 60_000).toISOString(),
    });
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "conflict" });
    expect((await problemOf(response)).details).toMatchObject({
      currentUpdatedAt: key.updatedAt.toISOString(),
    });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).toMatchObject({
      name: "Plan",
    });
  });

  test("is audited from the key as the update found it under its lock", async () => {
    const key = await insertKey();
    const auditLog = {} as TV3AuditLog;
    let update: Promise<Response> | undefined;

    // A write holding the key changes its description; the rename, started meanwhile, must audit the key
    // it changed, not the one it read before the lock.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
        await tx.contactAttributeKey.update({
          where: { id: key.id },
          data: { description: "Changed meanwhile" },
        });
        update = patch(keyAuth("writeA"), layout.directoryD, key.id, { name: "Renamed" }, auditLog);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await update)?.status).toBe(200);
    expect(auditLog).toMatchObject({
      oldObject: expect.objectContaining({ name: "Plan", description: "Changed meanwhile" }),
      newObject: expect.objectContaining({ name: "Renamed", description: "Changed meanwhile" }),
    });
  });

  test("the current expectedUpdatedAt goes through", async () => {
    const key = await insertKey();
    const response = await patch(keyAuth("writeA"), layout.directoryD, key.id, {
      name: "Renamed",
      expectedUpdatedAt: key.updatedAt.toISOString(),
    });
    expect(response.status).toBe(200);
  });
});

describe("deleting an attribute key", () => {
  test("a default key answers 403 and stays", async () => {
    const response = await remove(keyAuth("writeA"), layout.directoryD, layout.emailKeyD);
    expect(response.status).toBe(403);
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: layout.emailKeyD } })).not.toBeNull();
  });

  test("a key segment filters use answers 409 naming the shared segments and counting the private ones", async () => {
    const key = await insertKey();
    const shared = await insertSegment([groupedAttributeFilter(key.key)], { title: "Pro users" });
    // A survey's own targeting, made by the directory's other workspace.
    await insertSegment([attributeFilter(key.key)], { isPrivate: true, workspaceId: layout.workspaceB });

    const response = await remove(keyAuth("writeA"), layout.directoryD, key.id);
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_attribute_key_in_use" });
    expect((await problemOf(response)).details).toEqual({
      segments: [{ id: shared, title: "Pro users" }],
      segmentCount: 1,
      surveyTargetingCount: 1,
    });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("a segment of another directory naming the same key doesn't block the delete", async () => {
    const key = await insertKey();
    await prisma.segment.create({
      data: {
        title: "Elsewhere",
        workspaceId: layout.workspaceC,
        directoryId: layout.directoryF,
        filters: [attributeFilter(key.key)] as TBaseFilters,
      },
    });
    expect((await remove(keyAuth("writeA"), layout.directoryD, key.id)).status).toBe(204);
  });

  test("removes the key and its values, audited with the key as it was", async () => {
    const key = await insertKey();
    const contact = await prisma.contact.create({
      data: { workspaceId: layout.workspaceA, directoryId: layout.directoryD },
    });
    await prisma.contactAttribute.create({
      data: { contactId: contact.id, attributeKeyId: key.id, value: "pro" },
    });
    const auditLog = {} as TV3AuditLog;

    const response = await remove(keyAuth("writeB"), layout.directoryD, key.id, auditLog);
    expect(response.status).toBe(204);
    expect(await prisma.contactAttribute.count({ where: { attributeKeyId: key.id } })).toBe(0);
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: key.id,
      oldObject: expect.objectContaining({ id: key.id, key: key.key }),
    });
  });

  test("is audited with the key as the delete found it under its lock", async () => {
    const key = await insertKey();
    const auditLog = {} as TV3AuditLog;
    let deletion: Promise<Response> | undefined;

    // A write holding the key renames it; the delete, started meanwhile, must audit what it removed.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
        await tx.contactAttributeKey.update({ where: { id: key.id }, data: { name: "Renamed" } });
        deletion = remove(keyAuth("writeA"), layout.directoryD, key.id, auditLog);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect((await deletion)?.status).toBe(204);
    expect(auditLog.oldObject).toMatchObject({ id: key.id, name: "Renamed" });
  });

  test("the app's delete gets the same refusal", async () => {
    const key = await insertKey();
    await insertSegment([attributeFilter(key.key)]);
    await expect(deleteContactAttributeKey(key.id, layout.workspaceB)).rejects.toBeInstanceOf(
      ContactAttributeKeyInUseError
    );
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });
});

describe("a key delete racing a segment write that adds the key", () => {
  test("a delete waits for a segment write holding the key, then refuses", async () => {
    const key = await insertKey();
    const deleteIsWaiting = createGate();

    const segmentWrite = prisma.$transaction(
      async (tx) => {
        expect(await lockDirectoryAttributeKeys(tx, layout.directoryD, [key.key])).toEqual(
          new Set([key.key])
        );
        await deleteIsWaiting.wait;
        await tx.segment.create({
          data: {
            title: "Committed while the delete waited",
            workspaceId: layout.workspaceA,
            directoryId: layout.directoryD,
            filters: [attributeFilter(key.key)] as TBaseFilters,
          },
        });
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const deletion = remove(keyAuth("writeA"), layout.directoryD, key.id);
    await waitForBlockedLock();
    deleteIsWaiting.open();
    await segmentWrite;

    expect(await outcomeOf(await deletion)).toEqual({ status: 409, code: "contact_attribute_key_in_use" });
    expect(await prisma.contactAttributeKey.findUnique({ where: { id: key.id } })).not.toBeNull();
  });

  test("a segment write waits for a delete holding the key, then refuses the gone key", async () => {
    const key = await insertKey();
    const segmentsBefore = await prisma.segment.count({ where: { directoryId: layout.directoryD } });
    const segmentIsWaiting = createGate();

    const deletion = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactAttributeKey" WHERE "id" = ${key.id} FOR UPDATE`;
        await segmentIsWaiting.wait;
        await tx.contactAttributeKey.delete({ where: { id: key.id } });
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    const segment = createSegment(keyAuth("writeA"), key.key);
    await waitForBlockedLock();
    segmentIsWaiting.open();
    await deletion;

    const response = await segment;
    expect(response.status).toBe(422);
    expect(JSON.stringify((await problemOf(response)).invalid_params)).toContain(key.key);
    expect(await prisma.segment.count({ where: { directoryId: layout.directoryD } })).toBe(segmentsBefore);
  });

  test.each(["create", "update"] as const)(
    "a concurrent delete and segment %s never leave a segment naming a gone key",
    async (write) => {
      for (let round = 0; round < 5; round++) {
        const key = await insertKey();
        const segmentId = write === "update" ? await insertSegment([]) : undefined;
        const segmentWrite =
          segmentId === undefined
            ? createSegment(keyAuth("writeB"), key.key)
            : patchV3Segment({
                contactDirectoryId: layout.directoryD,
                segmentId,
                body: ZV3PatchSegmentBody.parse({ filters: [attributeFilter(key.key)] }),
                ...context(keyAuth("writeB")),
              });

        const [segmentOutcome, deleteOutcome] = await Promise.all([
          segmentWrite.then(outcomeOf),
          remove(keyAuth("writeA"), layout.directoryD, key.id).then(outcomeOf),
        ]);

        const keyStillThere = (await prisma.contactAttributeKey.count({ where: { id: key.id } })) === 1;
        if (keyStillThere) {
          expect(deleteOutcome).toEqual({ status: 409, code: "contact_attribute_key_in_use" });
          expect(segmentOutcome.status).toBe(write === "create" ? 201 : 200);
        } else {
          expect(deleteOutcome.status).toBe(204);
          expect(segmentOutcome.status).toBe(422);
        }
      }
    },
    60_000
  );
});
