import { prisma } from "@formbricks/database";
import { createV3Contact, patchV3Contact } from "@/app/api/v3/contacts/lib/contact-operations";
import { ZV3CreateContactBody, ZV3PatchContactBody } from "@/app/api/v3/contacts/lib/write-schemas";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * Seeding and request helpers shared by the `contact-operations.*.integration.test.ts` files: the v3
 * single-contact operations (ENG-7746, ADR 0069) against real PostgreSQL and SpiceDB, called the way the
 * routes and the MCP tools call them.
 *
 * Layout: workspaces A and B share directory D (matched on email); C has directory F of its own; G has
 * directory U, matched on userId; the foreign organization has its own workspace and directory.
 *
 * Each test file declares its own Contacts-licence `vi.mock` (mocks are hoisted per file) and runs `seed`
 * in its own `beforeAll`, so no file depends on another's data.
 */

type TKeyName = "writeA" | "writeB" | "readA" | "writeC" | "writeG" | "foreign";
type TKey = { id: string; organizationId: string; workspaceIds: string[]; permission: "read" | "write" };

const NONE = { read: false, write: false };

export const layout = {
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

export const keyAuth = (name: TKeyName) => apiKeyAuth(layout.keys[name]);

export const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

export const create = (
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

export const patch = (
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

export const dataOf = async (response: Response) => ((await response.clone().json()) as TContactBody).data;
export const problemOf = async (response: Response) => (await response.clone().json()) as TProblem;

let counter = 0;
export const uniqueEmail = () => `person${++counter}@example.com`;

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

export const seed = async () => {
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
