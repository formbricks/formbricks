import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryResource } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import {
  apiKeyAuth,
  create,
  dataOf,
  layout,
  owner,
  problemOf,
  seed,
  uniqueName,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/write-operations";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";

/**
 * Creating a contact directory through v3 (ENG-7746, ADR 0096).
 *
 * Against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call them. The rules are
 * the contact directory service's; these prove the v3 layer reaches them with the right caller and answers
 * them with the published problems. The seeded layout is described in the shared fixture.
 */

const entitlement = vi.hoisted(() => ({ contacts: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: vi.fn(() => Promise.resolve(entitlement.contacts)),
}));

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

  test("a workspace of another organization the caller also owns is the same 403, and nothing is created", async () => {
    const foreignWorkspace = await prisma.workspace.findFirstOrThrow({
      where: { organizationId: layout.foreignOrganizationId },
    });
    const name = uniqueName();

    const response = await create(sessionOf(layout.users.twoOrgOwner), {
      name,
      workspaceIds: [layout.spareWorkspace, foreignWorkspace.id],
    });

    expect(await outcomeOf(response)).toEqual({ status: 403, code: "forbidden" });
    expect(await prisma.contactDirectory.count({ where: { name } })).toBe(0);
    expect(
      (await prisma.workspace.findUniqueOrThrow({ where: { id: layout.spareWorkspace } })).contactDirectoryId
    ).toBeNull();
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
