import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  WRITE,
  apiKeyAuth,
  createDirectory,
  createWorkspace,
  directoryOf,
  layout,
  link,
  makeKey,
  owner,
  seed,
  unlink,
} from "@/app/api/v3/contact-directories/lib/__fixtures__/workspace-links";
import { outcomeOf, sessionOf } from "@/integration/dashboards-fixture";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { queueAuditEvent } from "@/modules/ee/audit-logs/lib/handler";

/**
 * Linking a workspace into a directory whose contents the caller can't write (ENG-7746, ADR 0063, ADR 0096).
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

/**
 * ENG-7746: linking a workspace to a directory with workspaces also needs contents write on the directory,
 * through a workspace linked to it. Without it, Contact directories write and manage on one workspace
 * would reach every directory's contents: unlink the workspace, then link it wherever.
 */
describe("linking into a directory whose contents the caller can't write", () => {
  /** Directory D, linked to X and holding a contact; W, a workspace with no directory. */
  const directoryWithContents = async () => {
    const [x, w] = [await createWorkspace(), await createWorkspace()];
    const directory = await createDirectory([x]);
    await prisma.contact.create({ data: { workspaceId: x, directoryId: directory.id } });
    return { directoryId: directory.id, x, w };
  };

  test("unlinking the one workspace a key manages, then linking it to a directory with contacts, is a 403", async () => {
    const own = await createWorkspace();
    const ownDirectory = await createDirectory([own]);
    const { directoryId, x } = await directoryWithContents();
    const auth = apiKeyAuth(await makeKey("escalation", WRITE, [{ workspaceId: own, permission: "manage" }]));

    expect((await unlink(auth, ownDirectory.id, own)).status).toBe(204);
    const linked = await link(auth, directoryId, own);

    expect(await outcomeOf(linked)).toEqual({ status: 403, code: "forbidden" });
    expect(await directoryOf(own)).toBeNull();
    expect(await directoryOf(x)).toBe(directoryId);
  });

  test("write on a workspace already linked to the directory is enough", async () => {
    const { directoryId, x, w } = await directoryWithContents();
    const auth = apiKeyAuth(
      await makeKey("writes-linked", WRITE, [
        { workspaceId: w, permission: "manage" },
        { workspaceId: x, permission: "write" },
      ])
    );

    expect((await link(auth, directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });

  test("read on a workspace already linked to the directory is not: read access never becomes write", async () => {
    const { directoryId, x, w } = await directoryWithContents();
    const auth = apiKeyAuth(
      await makeKey("reads-linked", WRITE, [
        { workspaceId: w, permission: "manage" },
        { workspaceId: x, permission: "read" },
      ])
    );

    expect(await outcomeOf(await link(auth, directoryId, w))).toEqual({ status: 403, code: "forbidden" });
    expect(await directoryOf(w)).toBeNull();
  });

  test("a truly empty directory with no workspaces needs only manage on the workspace", async () => {
    const w = await createWorkspace();
    const directory = await createDirectory();
    const auth = apiKeyAuth(await makeKey("empty", WRITE, [{ workspaceId: w, permission: "manage" }]));

    expect((await link(auth, directory.id, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directory.id);
  });

  test("linking a workspace the directory already has stays a no-op 200", async () => {
    const { directoryId, w } = await directoryWithContents();
    expect((await link(owner(), directoryId, w)).status).toBe(200);
    const auth = apiKeyAuth(await makeKey("repeat", WRITE, [{ workspaceId: w, permission: "manage" }]));

    expect((await link(auth, directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });

  test.each(["owner", "manager"] as const)("a session %s may still link", async (role) => {
    const { directoryId, w } = await directoryWithContents();

    expect((await link(sessionOf(layout.users[role]), directoryId, w)).status).toBe(200);
    expect(await directoryOf(w)).toBe(directoryId);
  });

  test("a link that waited for an unlink of the caller's only writable linked workspace is refused", async () => {
    const { directoryId, x, w } = await directoryWithContents();
    // A workspace the caller can't write, still linked once X goes, so the link is judged by write on
    // the directory's workspaces as its lock shows them. (Left with none, the contact it holds would
    // refuse the key anyway: workspace-links.populated-directory.integration.test.ts.)
    const y = await createWorkspace();
    await prisma.workspace.update({ where: { id: y }, data: { contactDirectoryId: directoryId } });
    const auth = apiKeyAuth(
      await makeKey("racing", WRITE, [
        { workspaceId: w, permission: "manage" },
        { workspaceId: x, permission: "write" },
      ])
    );
    let linking: Promise<Response> | undefined;

    // An unlink of X holds the directory's lock, as the service's save does; the link starts meanwhile,
    // after its access checks found X linked.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ContactDirectory" WHERE "id" = ${directoryId} FOR UPDATE`;
        await tx.workspace.update({ where: { id: x }, data: { contactDirectoryId: null } });
        linking = link(auth, directoryId, w);
        await waitForBlockOn(tx);
      },
      { timeout: 25_000, maxWait: 25_000 }
    );

    expect(await outcomeOf((await linking) as Response)).toEqual({ status: 403, code: "forbidden" });
    expect(await directoryOf(w)).toBeNull();
  });
});
