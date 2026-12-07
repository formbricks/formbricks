import { expect } from "vitest";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { bulkUpsertV3Contacts } from "@/app/api/v3/contacts/lib/bulk-contact-operations";
import { ZV3BulkUpsertContactsBody } from "@/app/api/v3/contacts/lib/write-schemas";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * Seeding and request helpers shared by the `bulk-operations.*.integration.test.ts` files:
 * `PUT /api/v3/contact-directories/{id}/contacts/bulk` (ENG-7746, ADR 0069) against real PostgreSQL and
 * SpiceDB, called the way the route and the MCP tool call it.
 *
 * Layout: workspaces A and B share directory D (matched on email); C has directory F of its own, used by
 * the tests that fill its key cap; G has directory U, matched on userId.
 *
 * Each test file declares its own Contacts-licence `vi.mock` (mocks are hoisted per file) and runs `seed`
 * in its own `beforeAll`, so no file depends on another's data.
 */

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "writeG";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

export const layout = {
  workspaceA: "",
  workspaceC: "",
  directoryD: "",
  directoryF: "",
  directoryU: "",
  owner: "",
  keys: {} as Record<TKeyName, TKey>,
};

export const keyAuth = (name: TKeyName): TV3Authentication => {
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

export const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

export type TAttributes = Record<string, string | number>;

export const bulk = (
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

export const resultOf = async (response: Response) => {
  expect(response.status).toBe(200);
  return ((await response.clone().json()) as { data: TResult }).data;
};
export const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

let counter = 0;
export const uniqueEmail = () => `bulk${++counter}@example.com`;

export const valueOf = async (contactId: string, key: string) =>
  (await prisma.contactAttribute.findFirst({
    where: { contactId, attributeKey: { key } },
    select: { value: true, valueNumber: true },
  })) ?? null;

export const contactsWithEmail = (directoryId: string, email: string) =>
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
export const insertContact = async (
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

export const seed = async () => {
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

/**
 * Waits until `waiters` sessions are blocked on the locks `tx` holds (`waitForBlockOn` in
 * `@/integration/postgres-locks` waits for one), so a race test can queue two writes behind one lock.
 */
export const waitForWaitersOn = async (
  tx: Prisma.TransactionClient,
  waiters: number,
  timeoutMs = 8_000
): Promise<void> => {
  const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS "pid"`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS "waiting" FROM pg_stat_activity
      WHERE ${pid}::int = ANY(pg_blocking_pids("pid"))`;
    if (waiting >= waiters) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`fewer than ${waiters} sessions blocked on the transaction's locks`);
};
