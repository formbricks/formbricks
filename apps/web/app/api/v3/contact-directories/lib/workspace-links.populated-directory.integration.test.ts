import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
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
  seed,
  unique,
  unlink,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/workspace-links";
import {
  archiveV3ContactDirectory,
  restoreV3ContactDirectory,
} from "@/app/api/v3/contact-directories/lib/operations";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";

/**
 * Linking a workspace into a directory with no workspaces that still holds contents (ENG-7746, ADR 0063,
 * ADR 0096). Unlinking and archiving keep a directory's contacts, custom attribute keys and shared
 * segments, so such a directory isn't empty: linking a workspace into it gives write on all of them
 * through that workspace. Only access covering the whole organization may: organization manage for a
 * session, write on every workspace of the organization for an API key.
 *
 * Against real PostgreSQL and SpiceDB, called the way the routes and the MCP tools call them. Each test
 * makes the directories and workspaces it changes, so no test depends on another's leftovers.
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

/** A directory that held X and a contact; X unlinked since, so it has no workspaces and keeps the contact. */
const workspacelessDirectoryWithContact = async () => {
  const x = await createWorkspace();
  const directory = await createDirectory([x]);
  await prisma.contact.create({ data: { workspaceId: x, directoryId: directory.id } });
  expect((await unlink(owner(), directory.id, x)).status).toBe(204);
  return directory.id;
};

/** A key with Contact directories write and manage on `workspaceId` alone. */
const managingOnly = async (workspaceId: string) =>
  apiKeyAuth(await makeKey("manages-one", WRITE, [{ workspaceId, permission: "manage" }]));

const forbidden = { status: 403, code: "forbidden" };

describe("linking into a directory with no workspaces that holds contents", () => {
  test("an archived directory with contacts, restored, can't be linked by a key managing one workspace", async () => {
    const directoryId = await workspacelessDirectoryWithContact();
    const w = await createWorkspace();
    const auth = await managingOnly(w);
    expect(
      (await archiveV3ContactDirectory({ contactDirectoryId: directoryId, ...context(owner()) })).status
    ).toBe(200);
    expect(
      (await restoreV3ContactDirectory({ contactDirectoryId: directoryId, ...context(auth) })).status
    ).toBe(200);

    expect(await outcomeOf(await link(auth, directoryId, w))).toEqual(forbidden);
    expect(await directoryOf(w)).toBeNull();
  });

  test("unlinking the one workspace a key manages, then linking it there, is a 403", async () => {
    const own = await createWorkspace();
    const ownDirectory = await createDirectory([own]);
    const directoryId = await workspacelessDirectoryWithContact();
    const auth = await managingOnly(own);

    expect((await unlink(auth, ownDirectory.id, own)).status).toBe(204);

    expect(await outcomeOf(await link(auth, directoryId, own))).toEqual(forbidden);
    expect(await directoryOf(own)).toBeNull();
  });

  test.each([
    [
      "a custom attribute key",
      (directoryId: string) =>
        prisma.contactAttributeKey.create({ data: { key: unique("plan").replace(" ", "_"), directoryId } }),
    ],
    [
      "a shared segment",
      (directoryId: string) =>
        prisma.segment.create({ data: { title: unique("Segment"), isPrivate: false, directoryId } }),
    ],
  ])("%s alone makes the directory one a key managing one workspace can't link", async (_label, add) => {
    const directory = await createDirectory();
    await add(directory.id);
    const w = await createWorkspace();

    expect(await outcomeOf(await link(await managingOnly(w), directory.id, w))).toEqual(forbidden);
    expect(await directoryOf(w)).toBeNull();
  });

  test("a truly empty directory, its default keys and a private segment aside, can still be linked", async () => {
    const directory = await createDirectory();
    await prisma.segment.create({
      data: { title: unique("Private"), isPrivate: true, directoryId: directory.id },
    });
    const w = await createWorkspace();

    expect((await link(await managingOnly(w), directory.id, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directory.id);
  });

  test.each(["owner", "manager"] as const)(
    "a session %s, managing the organization, may link it",
    async (role) => {
      const directoryId = await workspacelessDirectoryWithContact();
      const w = await createWorkspace();

      expect((await link(sessionOf(layout.users[role]), directoryId, w)).status).toBe(200);
      expect(await directoryOf(w)).toBe(directoryId);
    }
  );

  test("a key writing every workspace of the organization may link it; one missing a workspace may not", async () => {
    const directoryId = await workspacelessDirectoryWithContact();
    const w = await createWorkspace();
    const left = await createWorkspace();
    const workspaces = await prisma.workspace.findMany({
      where: { organizationId: layout.organizationId },
      select: { id: true },
    });
    const grants = workspaces.map(({ id }) => ({
      workspaceId: id,
      permission: id === w ? ("manage" as const) : ("write" as const),
    }));
    const missingOne = apiKeyAuth(
      await makeKey(
        "writes-all-but-one",
        WRITE,
        grants.filter(({ workspaceId }) => workspaceId !== left)
      )
    );
    const writesAll = apiKeyAuth(await makeKey("writes-all", WRITE, grants));

    expect(await outcomeOf(await link(missingOne, directoryId, w))).toEqual(forbidden);
    expect(await directoryOf(w)).toBeNull();

    expect((await link(writesAll, directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });
});
