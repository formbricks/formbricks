import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { zContactDirectoryResource } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import {
  apiKeyAuth,
  archive,
  createEmptyDirectory,
  dataOf,
  layout,
  owner,
  patch,
  restore,
  seed,
  storedDirectory,
  uniqueName,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/write-operations";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";

/**
 * Archiving and restoring a contact directory through v3 (ENG-7746, ADR 0096).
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
