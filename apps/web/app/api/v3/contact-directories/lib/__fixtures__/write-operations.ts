import { expect } from "vitest";
import { prisma } from "@formbricks/database";
import {
  archiveV3ContactDirectory,
  createV3ContactDirectory,
  patchV3ContactDirectory,
  restoreV3ContactDirectory,
} from "@/app/api/v3/contact-directories/lib/operations";
import {
  ZV3CreateContactDirectoryBody,
  ZV3PatchContactDirectoryBody,
} from "@/app/api/v3/contact-directories/lib/schemas";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";

/**
 * Shared seed and helpers for the `write-operations.*.integration.test.ts` files: the v3 contact directory
 * writes (ENG-7746, ADR 0096). Each test file imports its own copy of this module, so `layout` and the name
 * counter are per file. Every file must `vi.mock` the license check (Contacts entitlement) itself, and run
 * `beforeAll(seed, 120_000)`.
 *
 * Layout: workspace "Used" has directory "Used" of its own; workspaces "Free" and "Spare" have none; the
 * foreign organization has a directory of its own. Each test creates the directories it changes.
 */

export type TAccess = { read: boolean; write: boolean };
export type TKey = {
  id: string;
  organizationId: string;
  organizationAccess: { accessControl: TAccess; contactDirectories?: TAccess };
  workspaces: { workspaceId: string; permission: "read" | "write" | "manage" }[];
};

export const NONE: TAccess = { read: false, write: false };

export const layout = {
  organizationId: "",
  foreignOrganizationId: "",
  usedWorkspace: "",
  usedDirectory: "",
  freeWorkspace: "",
  spareWorkspace: "",
  foreignDirectory: "",
  users: { owner: "", member: "", twoOrgOwner: "" },
  keys: {} as Record<
    | "directoryWriter"
    | "writerManagingFree"
    | "writerWritingFree"
    | "directoryReader"
    | "workspaceOnly"
    | "foreign",
    TKey
  >,
};

export const apiKeyAuth = (key: TKey): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: key.organizationAccess,
    workspacePermissions: key.workspaces.map(({ workspaceId, permission }) => ({
      workspaceId,
      workspaceName: "W",
      permission,
    })),
  }) as never;

export const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

let nameCounter = 0;
export const uniqueName = (prefix = "Directory") => `${prefix} ${++nameCounter}`;

export const create = (auth: TV3Authentication, body: Record<string, unknown>, auditLog?: TV3AuditLog) =>
  createV3ContactDirectory({
    body: ZV3CreateContactDirectoryBody.parse({
      organizationId: layout.organizationId,
      name: uniqueName(),
      matchingKey: "email",
      ...body,
    }),
    ...context(auth, auditLog),
  });

export const patch = (
  auth: TV3Authentication,
  contactDirectoryId: string,
  body: Record<string, unknown>,
  auditLog?: TV3AuditLog
) =>
  patchV3ContactDirectory({
    contactDirectoryId,
    body: ZV3PatchContactDirectoryBody.parse(body),
    ...context(auth, auditLog),
  });

export const archive = (auth: TV3Authentication, contactDirectoryId: string, auditLog?: TV3AuditLog) =>
  archiveV3ContactDirectory({ contactDirectoryId, ...context(auth, auditLog) });

export const restore = (auth: TV3Authentication, contactDirectoryId: string, auditLog?: TV3AuditLog) =>
  restoreV3ContactDirectory({ contactDirectoryId, ...context(auth, auditLog) });

export type TDirectory = {
  id: string;
  name: string;
  matchingKey: string;
  isArchived: boolean;
  workspaces: { id: string; name: string }[];
  updatedAt: string;
};

export const dataOf = async (response: Response): Promise<TDirectory> =>
  ((await response.clone().json()) as { data: TDirectory }).data;

export const problemOf = async (response: Response) =>
  (await response.clone().json()) as {
    code: string;
    details?: Record<string, unknown>;
    invalid_params?: { name: string; code?: string }[];
  };

export const owner = () => sessionOf(layout.users.owner);

/** A directory no workspace uses, made the way the app makes one. */
export const createEmptyDirectory = async (): Promise<TDirectory> => {
  const response = await create(owner(), {});
  expect(response.status).toBe(201);
  return dataOf(response);
};

export const storedDirectory = (id: string) => prisma.contactDirectory.findUniqueOrThrow({ where: { id } });

export const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Directory Writes Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  layout.organizationId = organization.id;
  layout.foreignOrganizationId = foreign.id;

  const used = await createWorkspaceWithContactDirectory(organization.id, "Used");
  layout.usedWorkspace = used.workspaceId;
  layout.usedDirectory = used.directoryId;
  layout.freeWorkspace = (
    await prisma.workspace.create({ data: { name: "Free", organizationId: organization.id } })
  ).id;
  layout.spareWorkspace = (
    await prisma.workspace.create({ data: { name: "Spare", organizationId: organization.id } })
  ).id;
  layout.foreignDirectory = (await createWorkspaceWithContactDirectory(foreign.id, "Foreign")).directoryId;

  const makeUser = async (label: string, role: "owner" | "member", organizationIds = [organization.id]) => {
    const user = await prisma.user.create({ data: { email: `${label}@directory-writes.test`, name: label } });
    for (const organizationId of organizationIds) {
      await prisma.membership.create({ data: { accepted: true, organizationId, role, userId: user.id } });
    }
    return user.id;
  };
  layout.users = {
    owner: await makeUser("owner", "owner"),
    member: await makeUser("member", "member"),
    // Owns this organization and the foreign one, so manages workspaces in both.
    twoOrgOwner: await makeUser("two-org-owner", "owner", [organization.id, foreign.id]),
  };

  const makeKey = async (
    label: string,
    organizationAccess: TKey["organizationAccess"],
    workspaces: TKey["workspaces"] = [],
    organizationId = organization.id
  ): Promise<TKey> => {
    const key = await prisma.apiKey.create({
      data: { hashedKey: `${label}-hash`, label, organizationId, organizationAccess },
    });
    for (const { workspaceId, permission } of workspaces) {
      await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission, workspaceId } });
    }
    return { id: key.id, organizationId, organizationAccess, workspaces };
  };
  const writer = { accessControl: NONE, contactDirectories: { read: false, write: true } };
  layout.keys = {
    directoryWriter: await makeKey("directory-writer", writer),
    writerManagingFree: await makeKey("writer-managing-free", writer, [
      { workspaceId: layout.freeWorkspace, permission: "manage" },
    ]),
    writerWritingFree: await makeKey("writer-writing-free", writer, [
      { workspaceId: layout.freeWorkspace, permission: "write" },
    ]),
    directoryReader: await makeKey("directory-reader", {
      accessControl: NONE,
      contactDirectories: { read: true, write: false },
    }),
    workspaceOnly: await makeKey("workspace-only", { accessControl: NONE, contactDirectories: NONE }, [
      { workspaceId: layout.freeWorkspace, permission: "manage" },
    ]),
    foreign: await makeKey("foreign", writer, [], foreign.id),
  };

  await synchronizeAuthzedIntegrationFixture();
};
