import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@formbricks/database";
import type { TBaseFilters } from "@formbricks/types/segment";
import {
  createV3ContactAttributeKey,
  deleteV3ContactAttributeKey,
  getV3ContactAttributeKey,
  patchV3ContactAttributeKey,
} from "@/app/api/v3/contact-attribute-keys/lib/key-operations";
import {
  ZV3CreateContactAttributeKeyBody,
  ZV3PatchContactAttributeKeyBody,
} from "@/app/api/v3/contact-attribute-keys/lib/write-schemas";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { createV3Segment } from "@/app/api/v3/segments/lib/segment-operations";
import { ZV3CreateSegmentBody } from "@/app/api/v3/segments/lib/write-schemas";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * Seeding and request helpers shared by the `key-operations.*.integration.test.ts` files: the v3 single
 * attribute key operations (ENG-7746, ADR 0065) against real PostgreSQL and SpiceDB, called the way the
 * routes and the MCP tools call them.
 *
 * Layout: workspaces A and B share directory D; C has directory F of its own; the foreign organization has
 * its own workspace and directory.
 *
 * Each test file declares its own Contacts-licence `vi.mock` (mocks are hoisted per file) and runs `seed`
 * in its own `beforeAll`, so no file depends on another's data.
 */

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "foreign";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

export const layout = {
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

export const keyAuth = (name: TKeyName) => apiKeyAuth(layout.keys[name]);

export const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

let counter = 0;
export const uniqueKey = () => `attr_${++counter}`;

export const create = (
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

export const get = (auth: TV3Authentication, contactDirectoryId: string, contactAttributeKeyId: string) =>
  getV3ContactAttributeKey({ contactDirectoryId, contactAttributeKeyId, ...context(auth) });

export const patch = (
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

export const remove = (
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

export const dataOf = async (response: Response) => ((await response.clone().json()) as TKeyBody).data;
export const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

/** A custom key of directory D made by workspace A, straight in the database. */
export const insertKey = async (directoryId = layout.directoryD, workspaceId = layout.workspaceA) =>
  prisma.contactAttributeKey.create({
    data: { key: uniqueKey(), name: "Plan", directoryId, workspaceId, type: "custom" },
    select: { id: true, key: true, updatedAt: true },
  });

export const attributeFilter = (key: string) => ({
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
export const groupedAttributeFilter = (key: string) => ({
  id: createId(),
  connector: null,
  resource: [attributeFilter(key)],
});

export const insertSegment = async (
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

export const createSegment = (auth: TV3Authentication, key: string) =>
  createV3Segment({
    contactDirectoryId: layout.directoryD,
    body: ZV3CreateSegmentBody.parse({ title: `Segment ${++counter}`, filters: [attributeFilter(key)] }),
    ...context(auth),
  });

/**
 * Block until Postgres reports a lock request that has not been granted: the operation under test is
 * genuinely waiting on the row the test's own transaction holds (see attributes.integration.test.ts).
 */
export const waitForBlockedLock = async (timeoutMs = 15_000): Promise<void> => {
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

export const createGate = (): { wait: Promise<void>; open: () => void } => {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  return { wait, open };
};

export const seed = async () => {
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
