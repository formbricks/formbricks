import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  apiKeyAuth,
  createEmptyDirectory,
  dataOf,
  layout,
  owner,
  patch,
  problemOf,
  seed,
  storedDirectory,
  uniqueName,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/write-operations";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { outcomeOf } from "@/integration/dashboards-fixture";

/**
 * Renaming a contact directory through v3 (ENG-7746, ADR 0096).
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
