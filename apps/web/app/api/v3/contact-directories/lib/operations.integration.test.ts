import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryResource } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { listV3Workspaces } from "@/app/api/v3/workspaces/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { resetDb } from "@/integration/reset-db";
import { getV3ContactDirectory, listV3ContactDirectories } from "./operations";
import { ZV3ContactDirectoryListQuery } from "./schemas";

/**
 * The v3 contact directory reads (ENG-7746, ADR 0096) against real PostgreSQL and SpiceDB, called the way
 * the routes and the MCP tools call them. The API keys are projected into SpiceDB by the backfill, so
 * these also prove the Contact directories relations land and the permissions read them.
 *
 * Layout: workspaces A and B share directory D1 (three contacts); D2 is archived with no workspaces; C has
 * D3 of its own; the foreign organization has DX.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

type TOrganizationAccess = {
  accessControl: { read: boolean; write: boolean };
  contactDirectories?: { read: boolean; write: boolean };
};

type TKey = {
  id: string;
  organizationId: string;
  organizationAccess: TOrganizationAccess;
  workspaceId?: string;
};

const layout = {
  organizationId: "",
  foreignOrganizationId: "",
  workspaceA: "",
  workspaceB: "",
  workspaceC: "",
  directory1: "",
  archivedDirectory: "",
  directory3: "",
  foreignDirectory: "",
  users: { owner: "", manager: "", member: "" },
  keys: {} as Record<
    "directoryReader" | "directoryWriter" | "workspaceOnly" | "accessControl" | "legacy" | "foreign",
    TKey
  >,
};

const apiKeyAuth = (key: TKey): TV3Authentication =>
  ({
    type: "apiKey",
    apiKeyId: key.id,
    organizationId: key.organizationId,
    organizationAccess: key.organizationAccess,
    workspacePermissions: key.workspaceId
      ? [{ workspaceId: key.workspaceId, workspaceName: "A", permission: "manage" }]
      : [],
  }) as never;

const context = (authentication: TV3Authentication) => ({
  authentication,
  requestId: "req",
  instance: "/api/v3/contact-directories",
});

const list = (authentication: TV3Authentication, query: Record<string, unknown> = {}) =>
  listV3ContactDirectories({
    query: ZV3ContactDirectoryListQuery.parse({ organizationId: layout.organizationId, ...query }),
    ...context(authentication),
  });

const get = (authentication: TV3Authentication, contactDirectoryId: string) =>
  getV3ContactDirectory({ contactDirectoryId, ...context(authentication) });

type TListBody = { data: Record<string, unknown>[]; meta: { limit: number; nextCursor: string | null } };

const seed = async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Directories Org" } });
  const foreign = await prisma.organization.create({ data: { name: "Foreign Org" } });
  layout.organizationId = organization.id;
  layout.foreignOrganizationId = foreign.id;

  // Created one after the other, so "oldest first" has a known answer.
  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  layout.workspaceA = a.workspaceId;
  layout.directory1 = a.directoryId;
  layout.workspaceB = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "B");
  const archived = await prisma.contactDirectory.create({
    data: { organizationId: organization.id, name: "Archived", matchingKey: "userId", isArchived: true },
  });
  layout.archivedDirectory = archived.id;
  const c = await createWorkspaceWithContactDirectory(organization.id, "C");
  layout.workspaceC = c.workspaceId;
  layout.directory3 = c.directoryId;
  layout.foreignDirectory = (await createWorkspaceWithContactDirectory(foreign.id, "Foreign")).directoryId;

  await prisma.contact.createMany({
    data: [1, 2, 3].map(() => ({ directoryId: a.directoryId, workspaceId: a.workspaceId })),
  });

  const makeUser = async (label: string, role: "owner" | "manager" | "member") => {
    const user = await prisma.user.create({ data: { email: `${label}@directories.test`, name: label } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: organization.id, role, userId: user.id },
    });
    return user.id;
  };
  layout.users = {
    owner: await makeUser("owner", "owner"),
    manager: await makeUser("manager", "manager"),
    member: await makeUser("member", "member"),
  };

  const NONE = { read: false, write: false };
  const makeKey = async (
    label: string,
    organizationAccess: TOrganizationAccess,
    { organizationId = organization.id, workspaceId }: { organizationId?: string; workspaceId?: string } = {}
  ): Promise<TKey> => {
    const key = await prisma.apiKey.create({
      data: { hashedKey: `${label}-hash`, label, organizationId, organizationAccess },
    });
    if (workspaceId) {
      await prisma.apiKeyWorkspace.create({ data: { apiKeyId: key.id, permission: "manage", workspaceId } });
    }
    return { id: key.id, organizationId, organizationAccess, workspaceId };
  };
  layout.keys = {
    directoryReader: await makeKey("directory-reader", {
      accessControl: NONE,
      contactDirectories: { read: true, write: false },
    }),
    directoryWriter: await makeKey("directory-writer", {
      accessControl: NONE,
      contactDirectories: { read: false, write: true },
    }),
    workspaceOnly: await makeKey(
      "workspace-only",
      { accessControl: NONE, contactDirectories: NONE },
      { workspaceId: a.workspaceId }
    ),
    accessControl: await makeKey("access-control", {
      accessControl: { read: true, write: true },
      contactDirectories: NONE,
    }),
    // A key minted before Contact directories existed: no entry at all.
    legacy: await makeKey("legacy", { accessControl: { read: true, write: true } }),
    foreign: await makeKey(
      "foreign",
      { accessControl: NONE, contactDirectories: { read: true, write: true } },
      { organizationId: foreign.id }
    ),
  };

  await synchronizeAuthzedIntegrationFixture();
};

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
});

describe("who may read contact directories", () => {
  test.each([
    ["an Owner session", () => sessionOf(layout.users.owner)],
    ["a Manager session", () => sessionOf(layout.users.manager)],
    ["an API key with Contact directories read", () => apiKeyAuth(layout.keys.directoryReader)],
    ["an API key with Contact directories write", () => apiKeyAuth(layout.keys.directoryWriter)],
  ])("%s lists and gets them", async (_label, auth) => {
    expect(await outcomeOf(await list(auth()))).toEqual({ status: 200 });
    expect(await outcomeOf(await get(auth(), layout.directory1))).toEqual({ status: 200 });
  });

  test.each([
    ["a Member session", () => sessionOf(layout.users.member)],
    ["an API key with only workspace permissions", () => apiKeyAuth(layout.keys.workspaceOnly)],
    ["an API key with only Access control", () => apiKeyAuth(layout.keys.accessControl)],
    ["an API key minted before Contact directories existed", () => apiKeyAuth(layout.keys.legacy)],
  ])("%s gets the standard not-permitted problem on both", async (_label, auth) => {
    expect(await outcomeOf(await list(auth()))).toEqual({ status: 403, code: "forbidden" });
    expect(await outcomeOf(await get(auth(), layout.directory1))).toEqual({ status: 403, code: "forbidden" });
  });

  test("an API key may only name its own organization, and never reads another's directory", async () => {
    const foreignKey = apiKeyAuth(layout.keys.foreign);
    expect(await outcomeOf(await list(foreignKey))).toEqual({ status: 403, code: "forbidden" });
    expect(await outcomeOf(await get(foreignKey, layout.directory1))).toEqual({
      status: 403,
      code: "forbidden",
    });
    const ownKey = apiKeyAuth(layout.keys.directoryReader);
    expect(await outcomeOf(await get(ownKey, layout.foreignDirectory))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await list(ownKey, { organizationId: layout.foreignOrganizationId }))).toEqual({
      status: 403,
      code: "forbidden",
    });
  });

  test("an unknown directory answers the same 403 as one the caller can't reach", async () => {
    const response = await get(sessionOf(layout.users.owner), "clunknown0000000000000000");
    const unreachable = await get(apiKeyAuth(layout.keys.directoryReader), layout.foreignDirectory);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(await unreachable.json());
  });

  test("without Contacts on the plan, an authorized caller gets 403 after authorization", async () => {
    entitlement.contacts = false;
    const owner = sessionOf(layout.users.owner);
    const listed = await list(owner);
    expect(listed.status).toBe(403);
    expect(((await listed.json()) as { detail: string }).detail).toContain("contacts feature");
    expect((await get(owner, layout.directory1)).status).toBe(403);
    // An unauthorized caller still gets the authorization answer, not the plan.
    const member = await get(sessionOf(layout.users.member), layout.directory1);
    expect(((await member.json()) as { detail: string }).detail).not.toContain("contacts feature");
  });
});

describe("what a contact directory reads as", () => {
  test("the resource matches the contract: workspaces and a contact count, never contacts", async () => {
    const response = await get(apiKeyAuth(layout.keys.directoryReader), layout.directory1);
    const { data } = (await response.json()) as { data: Record<string, unknown> };

    expect(zContactDirectoryResource.parse(data)).toEqual(data);
    expect(data).toMatchObject({
      id: layout.directory1,
      organizationId: layout.organizationId,
      name: "A",
      matchingKey: "email",
      isArchived: false,
      workspaces: [
        { id: layout.workspaceA, name: "A" },
        { id: layout.workspaceB, name: "B" },
      ],
      contactCount: 3,
    });
    expect(Object.keys(data).sort()).toEqual(
      [
        "contactCount",
        "createdAt",
        "id",
        "isArchived",
        "matchingKey",
        "name",
        "organizationId",
        "updatedAt",
        "workspaces",
      ].sort()
    );
  });

  test("an archived directory reads with no workspaces", async () => {
    const response = await get(sessionOf(layout.users.owner), layout.archivedDirectory);
    expect(((await response.json()) as { data: unknown }).data).toMatchObject({
      isArchived: true,
      matchingKey: "userId",
      workspaces: [],
      contactCount: 0,
    });
  });

  test("the list holds every directory of the organization, archived ones included, oldest first", async () => {
    const body = (await (await list(sessionOf(layout.users.owner))).json()) as TListBody;
    expect(body.data.map(({ id }) => id)).toEqual([
      layout.directory1,
      layout.archivedDirectory,
      layout.directory3,
    ]);
    expect(body.data.every((directory) => zContactDirectoryResource.safeParse(directory).success)).toBe(true);
    expect(body.meta).toEqual({ limit: 50, nextCursor: null });
  });

  test("pages with a cursor, without skipping or repeating a directory", async () => {
    const owner = sessionOf(layout.users.owner);
    const first = (await (await list(owner, { limit: "2" })).json()) as TListBody;
    expect(first.data.map(({ id }) => id)).toEqual([layout.directory1, layout.archivedDirectory]);
    expect(first.meta.nextCursor).toEqual(expect.any(String));

    const second = (await (
      await list(owner, { limit: "2", cursor: first.meta.nextCursor })
    ).json()) as TListBody;
    expect(second.data.map(({ id }) => id)).toEqual([layout.directory3]);
    expect(second.meta.nextCursor).toBeNull();
  });

  test("a cursor is refused for another organization, and a forged one is a 400", async () => {
    const owner = sessionOf(layout.users.owner);
    const first = (await (await list(owner, { limit: "1" })).json()) as TListBody;

    // Another organization the caller owns, so only the cursor binding can refuse it.
    const other = await prisma.organization.create({ data: { name: "Second Org" } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: other.id, role: "owner", userId: layout.users.owner },
    });
    await synchronizeAuthzedIntegrationFixture();

    const rebound = await list(owner, { organizationId: other.id, cursor: first.meta.nextCursor });
    expect(rebound.status).toBe(400);
    expect(await outcomeOf(await list(owner, { cursor: "not-a-cursor" }))).toMatchObject({ status: 400 });
  });
});

describe("GET /api/v3/workspaces", () => {
  test("lists the workspaces a key can access, each with the contact directory it uses", async () => {
    const response = await listV3Workspaces({
      ...context(apiKeyAuth(layout.keys.workspaceOnly)),
      query: { limit: 50 },
    });
    const body = (await response.json()) as { data: unknown[] };
    expect(body.data).toEqual([
      {
        id: layout.workspaceA,
        name: "A",
        organizationId: layout.organizationId,
        contactDirectoryId: layout.directory1,
      },
    ]);
  });

  test("lists a session's workspaces with their contact directory, or null for one without", async () => {
    const withoutDirectory = await prisma.workspace.create({
      data: { name: "No directory", organizationId: layout.organizationId },
    });
    await synchronizeAuthzedIntegrationFixture();

    const response = await listV3Workspaces({
      ...context(sessionOf(layout.users.owner)),
      query: { limit: 50 },
    });
    const body = (await response.json()) as { data: { id: string; contactDirectoryId: string | null }[] };
    expect(
      Object.fromEntries(body.data.map(({ id, contactDirectoryId }) => [id, contactDirectoryId]))
    ).toEqual({
      [layout.workspaceA]: layout.directory1,
      [layout.workspaceB]: layout.directory1,
      [layout.workspaceC]: layout.directory3,
      [withoutDirectory.id]: null,
    });
  });

  test("pages a session's workspaces by name with a cursor bound to the caller", async () => {
    const owner = sessionOf(layout.users.owner);
    const walk: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await listV3Workspaces({ ...context(owner), query: { limit: 2, cursor } });
      const body = (await response.json()) as {
        data: { name: string }[];
        meta: { limit: number; nextCursor: string | null };
      };
      expect(body.meta.limit).toBe(2);
      walk.push(...body.data.map(({ name }) => name));
      cursor = body.meta.nextCursor ?? undefined;
    } while (cursor);
    expect(walk).toEqual(["A", "B", "C", "No directory"]);

    const first = (await (await listV3Workspaces({ ...context(owner), query: { limit: 1 } })).json()) as {
      meta: { nextCursor: string };
    };
    const rebound = await listV3Workspaces({
      ...context(sessionOf(layout.users.manager)),
      query: { limit: 1, cursor: first.meta.nextCursor },
    });
    expect(rebound.status).toBe(400);
  });
});
