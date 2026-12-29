import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryResource } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import {
  NONE,
  READ,
  WRITE,
  apiKeyAuth,
  context,
  createDirectory,
  createWorkspace,
  directoryOf,
  layout,
  link,
  makeKey,
  owner,
  problemOf,
  seed,
  unique,
  unlink,
  workspaceIdsOf,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/workspace-links";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { listV3Workspaces } from "@/app/api/v3/workspaces/lib/operations";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";
import { createV3ContactDirectory } from "./operations";
import { ZV3CreateContactDirectoryBody } from "./schemas";

/**
 * Linking a workspace through v3, and who may link and unlink (ENG-7746, ADR 0063, ADR 0096).
 *
 * Against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call them. The rules are
 * the contact directory service's; these prove the v3 layer asks for Contact directories write plus manage
 * on the workspace, and answers the rules with the published problems.
 *
 * Each test makes the directories and workspaces it changes, so no test depends on another's leftovers.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));
// The audit entries the operations queue; the audit log's own storage is not part of this test.
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn(() => Promise.resolve()),
}));

beforeAll(seed, 120_000);

beforeEach(() => {
  entitlement.contacts = true;
  vi.mocked(queueAuditEvent).mockClear();
});

describe("a script gives a new workspace a contact directory with v3 only", () => {
  test("creates a directory, links the workspace, and reads its contactDirectoryId", async () => {
    const workspaceId = await createWorkspace("New workspace");
    const key = await makeKey("provisioner", WRITE, [{ workspaceId, permission: "manage" }]);
    const auth = apiKeyAuth(key);

    const created = await createV3ContactDirectory({
      body: ZV3CreateContactDirectoryBody.parse({
        organizationId: layout.organizationId,
        name: unique("Provisioned"),
        matchingKey: "userId",
      }),
      ...context(auth),
    });
    expect(created.status).toBe(201);
    const { id: contactDirectoryId } = ((await created.json()) as { data: { id: string } }).data;

    const linked = await link(auth, contactDirectoryId, workspaceId);
    expect(linked.status).toBe(200);
    const directory = ((await linked.json()) as { data: unknown }).data;
    expect(zContactDirectoryResource.parse(directory)).toMatchObject({
      id: contactDirectoryId,
      workspaces: [{ id: workspaceId, name: "New workspace" }],
    });

    const workspaces = await listV3Workspaces({ query: { limit: 50 }, ...context(auth) });
    expect(workspaces.status).toBe(200);
    const { data } = (await workspaces.json()) as {
      data: { id: string; contactDirectoryId: string | null }[];
    };
    expect(data).toEqual([expect.objectContaining({ id: workspaceId, contactDirectoryId })]);
  });
});

describe("linking a workspace", () => {
  test("adds it next to the directory's other workspaces, moves updatedAt, and audits before and after", async () => {
    const [kept, joining] = [await createWorkspace(), await createWorkspace()];
    const directory = await createDirectory([kept]);
    const auditLog = {} as TV3AuditLog;

    const response = await link(owner(), directory.id, joining, auditLog);

    expect(response.status).toBe(200);
    expect((await workspaceIdsOf(response)).sort()).toEqual([kept, joining].sort());
    expect(await directoryOf(joining)).toBe(directory.id);
    const stored = await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } });
    expect(stored.updatedAt.getTime()).toBeGreaterThanOrEqual(new Date(directory.updatedAt).getTime());
    expect(auditLog).toMatchObject({
      organizationId: layout.organizationId,
      targetId: directory.id,
      oldObject: { workspaceIds: [kept] },
      newObject: { workspaceIds: [kept, joining].sort(), pausedSurveyIds: [] },
    });
  });

  test("linking a workspace the directory already has changes nothing, so a retry is safe", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory([workspaceId]);
    const before = await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } });

    const response = await link(owner(), directory.id, workspaceId);

    expect(response.status).toBe(200);
    expect(await workspaceIdsOf(response)).toEqual([workspaceId]);
    expect(
      (await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directory.id } })).updatedAt
    ).toEqual(before.updatedAt);
  });

  test("a workspace that uses another directory is a 409 naming it, and it stays where it is", async () => {
    const workspaceId = await createWorkspace();
    const current = await createDirectory([workspaceId]);
    const other = await createDirectory();

    const response = await link(owner(), other.id, workspaceId);

    expect(await outcomeOf(response)).toEqual({
      status: 409,
      code: "contact_directory_workspace_in_other_directory",
    });
    expect((await problemOf(response)).details).toEqual({ workspaceIds: [workspaceId] });
    expect(await directoryOf(workspaceId)).toBe(current.id);
  });

  test("an archived directory is a 409 and takes no workspace", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    await prisma.contactDirectory.update({ where: { id: directory.id }, data: { isArchived: true } });

    expect(await outcomeOf(await link(owner(), directory.id, workspaceId))).toEqual({
      status: 409,
      code: "contact_directory_archived",
    });
    expect(await directoryOf(workspaceId)).toBeNull();
  });

  test("of two links of one workspace to two directories at once, exactly one wins", async () => {
    const workspaceId = await createWorkspace();
    const [first, second] = [await createDirectory(), await createDirectory()];

    const outcomes = await Promise.all(
      [first, second].map((directory) => link(owner(), directory.id, workspaceId).then(outcomeOf))
    );

    expect(outcomes).toEqual(
      expect.arrayContaining([
        { status: 200 },
        { status: 409, code: "contact_directory_workspace_in_other_directory" },
      ])
    );
    expect([first.id, second.id]).toContain(await directoryOf(workspaceId));
  });
});

describe("who may link and unlink", () => {
  test.each([
    ["Contact directories write with only write on the workspace", WRITE, "write" as const],
    ["Contact directories read with manage on the workspace", READ, "manage" as const],
    ["manage on the workspace alone", NONE, "manage" as const],
  ])("an API key with %s may do neither", async (_label, contactDirectories, permission) => {
    const workspaceId = await createWorkspace();
    const linked = await createWorkspace();
    const directory = await createDirectory([linked]);
    const auth = apiKeyAuth(
      await makeKey("refused", contactDirectories, [
        { workspaceId, permission },
        { workspaceId: linked, permission },
      ])
    );

    expect(await outcomeOf(await link(auth, directory.id, workspaceId))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await unlink(auth, directory.id, linked, "keep"))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await directoryOf(workspaceId)).toBeNull();
    expect(await directoryOf(linked)).toBe(directory.id);
  });

  test("a Member session may do neither", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    expect(await outcomeOf(await link(sessionOf(layout.users.member), directory.id, workspaceId))).toEqual({
      status: 403,
      code: "forbidden",
    });
  });

  test("a workspace of another organization is a 403, even for a caller who manages both", async () => {
    const directory = await createDirectory();
    const auth = sessionOf(layout.users.twoOrgOwner);

    expect(await outcomeOf(await link(auth, directory.id, layout.foreignWorkspace))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await outcomeOf(await unlink(auth, directory.id, layout.foreignWorkspace))).toEqual({
      status: 403,
      code: "forbidden",
    });
    expect(await directoryOf(layout.foreignWorkspace)).not.toBe(directory.id);
  });

  test("an unknown directory answers like an unknown workspace, and like a directory of another organization", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    const foreignDirectoryId = (await directoryOf(layout.foreignWorkspace)) as string;

    const unknownDirectory = await link(owner(), "clunknown0000000000000000", workspaceId);
    const foreignDirectory = await link(owner(), foreignDirectoryId, workspaceId);
    const unknownWorkspace = await link(owner(), directory.id, "clunknown0000000000000000");
    for (const response of [unknownDirectory, foreignDirectory, unknownWorkspace]) {
      expect(await outcomeOf(response)).toEqual({ status: 403, code: "forbidden" });
    }
  });

  test("without Contacts on the plan, an authorized caller gets 403 after authorization", async () => {
    const workspaceId = await createWorkspace();
    const directory = await createDirectory();
    entitlement.contacts = false;

    const refused = await link(owner(), directory.id, workspaceId);
    expect(refused.status).toBe(403);
    expect((await problemOf(refused)).detail).toContain("contacts feature");
    const member = await link(sessionOf(layout.users.member), directory.id, workspaceId);
    expect((await problemOf(member)).detail).not.toContain("contacts feature");
    expect(await directoryOf(workspaceId)).toBeNull();
  });
});
