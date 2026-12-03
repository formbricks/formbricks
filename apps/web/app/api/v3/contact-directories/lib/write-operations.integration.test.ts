import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryResource } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";
import {
  archiveV3ContactDirectory,
  createV3ContactDirectory,
  patchV3ContactDirectory,
  restoreV3ContactDirectory,
} from "./operations";
import { ZV3CreateContactDirectoryBody, ZV3PatchContactDirectoryBody } from "./schemas";

/**
 * The v3 contact directory writes (ENG-7746, ADR 0065): create, rename, archive and restore, against real
 * PostgreSQL and SpiceDB, called the way the routes and the MCP tools call them. The rules are the
 * contact directory service's; these prove the v3 layer reaches them with the right caller and answers
 * them with the published problems.
 *
 * Layout: workspace "Used" has directory "Used" of its own; workspaces "Free" and "Spare" have none; the
 * foreign organization has a directory of its own. Each test creates the directories it changes.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(async () => entitlement.contacts),
}));

type TAccess = { read: boolean; write: boolean };
type TKey = {
  id: string;
  organizationId: string;
  organizationAccess: { accessControl: TAccess; contactDirectories?: TAccess };
  workspaces: { workspaceId: string; permission: "read" | "write" | "manage" }[];
};

const NONE: TAccess = { read: false, write: false };

const layout = {
  organizationId: "",
  foreignOrganizationId: "",
  usedWorkspace: "",
  usedDirectory: "",
  freeWorkspace: "",
  spareWorkspace: "",
  foreignDirectory: "",
  users: { owner: "", member: "" },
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

const apiKeyAuth = (key: TKey): TV3Authentication =>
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

const context = (authentication: TV3Authentication, auditLog?: TV3AuditLog) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
  ...(auditLog ? { auditLog } : {}),
});

let nameCounter = 0;
const uniqueName = (prefix = "Directory") => `${prefix} ${++nameCounter}`;

const create = (auth: TV3Authentication, body: Record<string, unknown>, auditLog?: TV3AuditLog) =>
  createV3ContactDirectory({
    body: ZV3CreateContactDirectoryBody.parse({
      organizationId: layout.organizationId,
      name: uniqueName(),
      matchingKey: "email",
      ...body,
    }),
    ...context(auth, auditLog),
  });

const patch = (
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

const archive = (auth: TV3Authentication, contactDirectoryId: string, auditLog?: TV3AuditLog) =>
  archiveV3ContactDirectory({ contactDirectoryId, ...context(auth, auditLog) });

const restore = (auth: TV3Authentication, contactDirectoryId: string, auditLog?: TV3AuditLog) =>
  restoreV3ContactDirectory({ contactDirectoryId, ...context(auth, auditLog) });

type TDirectory = {
  id: string;
  name: string;
  matchingKey: string;
  isArchived: boolean;
  workspaces: { id: string; name: string }[];
  updatedAt: string;
};

const dataOf = async (response: Response): Promise<TDirectory> =>
  ((await response.clone().json()) as { data: TDirectory }).data;

const problemOf = async (response: Response) =>
  (await response.clone().json()) as {
    code: string;
    details?: Record<string, unknown>;
    invalid_params?: { name: string; code?: string }[];
  };

const owner = () => sessionOf(layout.users.owner);

/** A directory no workspace uses, made the way the app makes one. */
const createEmptyDirectory = async (): Promise<TDirectory> => {
  const response = await create(owner(), {});
  expect(response.status).toBe(201);
  return dataOf(response);
};

const storedDirectory = (id: string) => prisma.contactDirectory.findUniqueOrThrow({ where: { id } });

const seed = async () => {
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

  const makeUser = async (label: string, role: "owner" | "member") => {
    const user = await prisma.user.create({ data: { email: `${label}@directory-writes.test`, name: label } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: organization.id, role, userId: user.id },
    });
    return user.id;
  };
  layout.users = { owner: await makeUser("owner", "owner"), member: await makeUser("member", "member") };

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

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("creating a contact directory", () => {
  test("an Owner creates one no workspace uses yet, with the default attribute keys and an audit", async () => {
    const auditLog = {} as TV3AuditLog;
    const name = uniqueName("Northwind");
    const response = await create(owner(), { name: `  ${name} `, matchingKey: "userId" }, auditLog);

    expect(response.status).toBe(201);
    const directory = await dataOf(response);
    expect(zContactDirectoryResource.parse(directory)).toEqual(directory);
    expect(directory).toMatchObject({ name, matchingKey: "userId", isArchived: false, workspaces: [] });
    expect(response.headers.get("Location")).toBe(`/api/v3/contact-directories/${directory.id}`);
    const keys = await prisma.contactAttributeKey.findMany({
      where: { directoryId: directory.id },
      select: { key: true },
    });
    expect(keys.map(({ key }) => key).sort()).toEqual([
      "email",
      "firstName",
      "language",
      "lastName",
      "userId",
    ]);
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      newObject: { name, matchingKey: "userId", workspaceIds: [] },
    });
  });

  test("an API key with Contact directories write and manage on a workspace links it", async () => {
    const response = await create(apiKeyAuth(layout.keys.writerManagingFree), {
      workspaceIds: [layout.freeWorkspace, layout.freeWorkspace],
    });

    expect(response.status).toBe(201);
    const directory = await dataOf(response);
    expect(directory.workspaces).toEqual([{ id: layout.freeWorkspace, name: "Free" }]);
    expect(
      (await prisma.workspace.findUniqueOrThrow({ where: { id: layout.freeWorkspace } })).contactDirectoryId
    ).toBe(directory.id);

    // Free is taken now; give it back for the tests after.
    await prisma.workspace.update({
      where: { id: layout.freeWorkspace },
      data: { contactDirectoryId: null },
    });
  });

  test.each([
    ["only write on the workspace", () => apiKeyAuth(layout.keys.writerWritingFree)],
    ["no permission on the workspace", () => apiKeyAuth(layout.keys.directoryWriter)],
  ])("linking a workspace with %s answers 403 and creates nothing", async (_label, auth) => {
    const name = uniqueName();
    expect(await outcomeOf(await create(auth(), { name, workspaceIds: [layout.freeWorkspace] }))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await prisma.contactDirectory.count({ where: { name } })).toBe(0);
  });

  test("an unknown workspace and another organization's answer the 403 an unmanaged one does", async () => {
    const foreignWorkspace = await prisma.workspace.findFirstOrThrow({
      where: { organizationId: layout.foreignOrganizationId },
    });
    for (const workspaceId of ["clunknown0000000000000000", foreignWorkspace.id]) {
      expect(await outcomeOf(await create(owner(), { workspaceIds: [workspaceId] }))).toEqual({
        status: 403,
        code: "forbidden",
      });
    }
  });

  test.each([
    ["a Member session", () => sessionOf(layout.users.member)],
    ["an API key with Contact directories read", () => apiKeyAuth(layout.keys.directoryReader)],
    ["an API key with only workspace permissions", () => apiKeyAuth(layout.keys.workspaceOnly)],
    ["an API key of another organization", () => apiKeyAuth(layout.keys.foreign)],
  ])("%s gets the standard not-permitted problem", async (_label, auth) => {
    expect(await outcomeOf(await create(auth(), {}))).toEqual({ status: 403, code: "forbidden" });
  });

  test("a name another directory holds, whatever its case, is a 409", async () => {
    const response = await create(owner(), { name: "USED" });
    expect(await outcomeOf(response)).toEqual({ status: 409, code: "contact_directory_name_taken" });
  });

  test("a workspace that uses another directory is a 409 naming it, and nothing is written", async () => {
    const name = uniqueName();
    const response = await create(owner(), {
      name,
      workspaceIds: [layout.spareWorkspace, layout.usedWorkspace],
    });

    expect(await outcomeOf(response)).toEqual({
      status: 409,
      code: "contact_directory_workspace_in_other_directory",
    });
    expect((await problemOf(response)).details).toEqual({ workspaceIds: [layout.usedWorkspace] });
    expect(await prisma.contactDirectory.count({ where: { name } })).toBe(0);
    expect(
      (await prisma.workspace.findUniqueOrThrow({ where: { id: layout.spareWorkspace } })).contactDirectoryId
    ).toBeNull();
  });

  test("without Contacts on the plan, an authorized caller gets 403 after authorization", async () => {
    entitlement.contacts = false;
    const refused = await create(owner(), {});
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { detail: string }).detail).toContain("contacts feature");
    const member = await create(sessionOf(layout.users.member), {});
    expect(((await member.json()) as { detail: string }).detail).not.toContain("contacts feature");
  });
});

describe("renaming a contact directory", () => {
  test("changes the name, moves updatedAt, and audits the directory before and after", async () => {
    const directory = await createEmptyDirectory();
    const auditLog = {} as TV3AuditLog;
    const name = uniqueName("Renamed");

    const response = await patch(apiKeyAuth(layout.keys.directoryWriter), directory.id, { name }, auditLog);

    expect(response.status).toBe(200);
    const renamed = await dataOf(response);
    expect(renamed).toMatchObject({ id: directory.id, name });
    expect(new Date(renamed.updatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(directory.updatedAt).getTime()
    );
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      oldObject: { name: directory.name, workspaceIds: [], isArchived: false },
      newObject: { name, workspaceIds: [], isArchived: false },
    });
  });

  test("a name another directory holds, whatever its case, is a 409", async () => {
    const directory = await createEmptyDirectory();
    expect(await outcomeOf(await patch(owner(), directory.id, { name: "used" }))).toEqual({
      status: 409,
      code: "contact_directory_name_taken",
    });
  });

  test("matchingKey and isArchived sent back as stored change nothing; any other value is a 422", async () => {
    const directory = await createEmptyDirectory();
    const before = await storedDirectory(directory.id);

    const echoed = await patch(owner(), directory.id, { matchingKey: "email", isArchived: false });
    expect(echoed.status).toBe(200);
    expect((await storedDirectory(directory.id)).updatedAt).toEqual(before.updatedAt);

    const refused = await patch(owner(), directory.id, {
      name: uniqueName(),
      matchingKey: "userId",
      isArchived: true,
    });
    expect(await outcomeOf(refused)).toEqual({ status: 422, code: "unprocessable_content" });
    expect((await problemOf(refused)).invalid_params).toEqual([
      expect.objectContaining({ name: "matchingKey", code: "read_only_field" }),
      expect.objectContaining({ name: "isArchived", code: "read_only_field" }),
    ]);
    const after = await storedDirectory(directory.id);
    expect(after).toMatchObject({ name: directory.name, matchingKey: "email", isArchived: false });
  });

  test("a stale expectedUpdatedAt is a 409 with both instants, the current one goes through", async () => {
    const directory = await createEmptyDirectory();
    const stale = new Date(new Date(directory.updatedAt).getTime() - 1000).toISOString();

    const refused = await patch(owner(), directory.id, { name: uniqueName(), expectedUpdatedAt: stale });
    expect(await outcomeOf(refused)).toEqual({ status: 409, code: "conflict" });
    expect((await problemOf(refused)).details).toEqual({
      expectedUpdatedAt: stale,
      currentUpdatedAt: directory.updatedAt,
    });
    expect((await storedDirectory(directory.id)).name).toBe(directory.name);

    const name = uniqueName();
    const applied = await patch(owner(), directory.id, { name, expectedUpdatedAt: directory.updatedAt });
    expect(applied.status).toBe(200);
    expect((await dataOf(applied)).name).toBe(name);
  });

  test("of two renames sent with the same expectedUpdatedAt, exactly one is applied", async () => {
    const directory = await createEmptyDirectory();
    // Backdated, so the winner's write moves updatedAt even within the same millisecond.
    const past = new Date("2026-01-01T00:00:00.000Z");
    await prisma.contactDirectory.update({ where: { id: directory.id }, data: { updatedAt: past } });

    const [first, second] = [uniqueName(), uniqueName()];
    const outcomes = await Promise.all(
      [first, second].map((name) =>
        patch(owner(), directory.id, { name, expectedUpdatedAt: past.toISOString() }).then(outcomeOf)
      )
    );

    expect(outcomes).toEqual(expect.arrayContaining([{ status: 200 }, { status: 409, code: "conflict" }]));
    expect([first, second]).toContain((await storedDirectory(directory.id)).name);
  });

  test("an empty body answers the directory as it is", async () => {
    const directory = await createEmptyDirectory();
    const response = await patch(owner(), directory.id, {});
    expect(response.status).toBe(200);
    expect(await dataOf(response)).toEqual(directory);
  });

  test("Contact directories read is not enough, and an unknown directory answers like another org's", async () => {
    const directory = await createEmptyDirectory();
    const reader = apiKeyAuth(layout.keys.directoryReader);
    expect(await outcomeOf(await patch(reader, directory.id, { name: uniqueName() }))).toEqual({
      status: 403,
      code: "forbidden",
    });

    const unknown = await patch(owner(), "clunknown0000000000000000", { name: uniqueName() });
    const foreign = await patch(apiKeyAuth(layout.keys.directoryWriter), layout.foreignDirectory, {
      name: uniqueName(),
    });
    expect(unknown.status).toBe(403);
    expect(await unknown.json()).toEqual(await foreign.json());
  });
});

describe("archiving and restoring a contact directory", () => {
  test("archiving a directory a workspace uses is a 409 and changes nothing (ADR 0064)", async () => {
    const response = await archive(owner(), layout.usedDirectory);

    expect(await outcomeOf(response)).toEqual({
      status: 409,
      code: "contact_directory_archive_has_workspaces",
    });
    expect((await storedDirectory(layout.usedDirectory)).isArchived).toBe(false);
    expect(
      (await prisma.workspace.findUniqueOrThrow({ where: { id: layout.usedWorkspace } })).contactDirectoryId
    ).toBe(layout.usedDirectory);
  });

  test("archives a directory no workspace uses, restores it without one, and audits both", async () => {
    const directory = await createEmptyDirectory();
    const writer = apiKeyAuth(layout.keys.directoryWriter);

    const archiveLog = {} as TV3AuditLog;
    const archived = await archive(writer, directory.id, archiveLog);
    expect(archived.status).toBe(200);
    const archivedData = await dataOf(archived);
    expect(zContactDirectoryResource.parse(archivedData)).toEqual(archivedData);
    expect(archivedData).toMatchObject({ id: directory.id, isArchived: true, workspaces: [] });
    expect(archiveLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      oldObject: { isArchived: false },
      newObject: { isArchived: true },
    });

    const restoreLog = {} as TV3AuditLog;
    const restored = await restore(writer, directory.id, restoreLog);
    expect(restored.status).toBe(200);
    expect(await dataOf(restored)).toMatchObject({ id: directory.id, isArchived: false, workspaces: [] });
    expect(restoreLog).toMatchObject({ oldObject: { isArchived: true }, newObject: { isArchived: false } });
  });

  test("archiving an archived directory and restoring an active one change nothing", async () => {
    const directory = await createEmptyDirectory();
    await archive(owner(), directory.id);
    const archivedAt = (await storedDirectory(directory.id)).updatedAt;

    expect((await archive(owner(), directory.id)).status).toBe(200);
    expect((await storedDirectory(directory.id)).updatedAt).toEqual(archivedAt);

    await restore(owner(), directory.id);
    const restoredAt = (await storedDirectory(directory.id)).updatedAt;
    expect((await restore(owner(), directory.id)).status).toBe(200);
    expect((await storedDirectory(directory.id)).updatedAt).toEqual(restoredAt);
  });

  test("an archived directory can still be renamed", async () => {
    const directory = await createEmptyDirectory();
    await archive(owner(), directory.id);
    const name = uniqueName();
    const response = await patch(owner(), directory.id, { name, isArchived: true });
    expect(await dataOf(response)).toMatchObject({ name, isArchived: true });
  });

  test.each([
    ["an API key with Contact directories read", () => apiKeyAuth(layout.keys.directoryReader)],
    ["an API key with only workspace permissions", () => apiKeyAuth(layout.keys.workspaceOnly)],
    ["a Member session", () => sessionOf(layout.users.member)],
  ])("%s may do neither", async (_label, auth) => {
    const directory = await createEmptyDirectory();
    expect(await outcomeOf(await archive(auth(), directory.id))).toEqual({ status: 403, code: "forbidden" });
    expect(await outcomeOf(await restore(auth(), directory.id))).toEqual({ status: 403, code: "forbidden" });
    expect((await storedDirectory(directory.id)).isArchived).toBe(false);
  });

  test("without Contacts on the plan, both answer 403", async () => {
    const directory = await createEmptyDirectory();
    entitlement.contacts = false;
    expect((await archive(owner(), directory.id)).status).toBe(403);
    expect((await restore(owner(), directory.id)).status).toBe(403);
  });
});
