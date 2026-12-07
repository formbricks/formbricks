import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { setWorkspaceDefaultBrandKit } from "./service";

/**
 * ADR-0068 against real PostgreSQL: a write that stores a kit (a survey's, a Workspace default kit)
 * re-checks inside its transaction that the kit is available in the workspace, and serializes with a save
 * that narrows the kit, so a narrowing that commits while the write waits is not slipped past.
 */
describe("using a kit inside the write", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  /** Whether some other connection of this database waits for a row lock, as a write blocked on the kit does. */
  const isWaitingForRowLock = async (): Promise<boolean> => {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::INT AS "waiting" FROM pg_locks l
      JOIN pg_stat_activity a ON a."pid" = l."pid"
      WHERE NOT l."granted" AND a."datname" = current_database() AND a."pid" <> pg_backend_pid()
    `;
    return waiting > 0;
  };

  const narrowTo = (brandKitId: string, workspaceId: string) =>
    prisma.brandKit.update({
      where: { id: brandKitId },
      data: { availability: "workspaces", workspaces: { create: { workspaceId } } },
    });

  test("a Workspace default kit not available in the workspace is refused, and nothing is written", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.create({ data: { organizationId, name: "AEG", styling: {} } });
    await narrowTo(kit.id, germany.id);

    await expect(setWorkspaceDefaultBrandKit(austria.id, kit.id)).rejects.toBeInstanceOf(AuthorizationError);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: austria.id } })).defaultBrandKitId).toBe(
      austria.defaultBrandKitId
    );
  });

  test("a kit of another organization is not found", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const elsewhere = await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });

    await expect(setWorkspaceDefaultBrandKit(germany.id, elsewhere.defaultBrandKitId!)).rejects.toMatchObject(
      {
        name: "BrandKitNotUsableError",
        reason: "not_found",
      }
    );
  });

  test("a narrowing that commits while the write waits on the kit refuses the write", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.create({ data: { organizationId, name: "AEG", styling: {} } });

    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // What `updateBrandKit` does when it narrows: the kit row FOR UPDATE, then the availability rows.
    const narrowing = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "BrandKit" WHERE "id" = ${kit.id} FOR UPDATE`;
        locked();
        await released;
        await tx.brandKitWorkspace.create({ data: { brandKitId: kit.id, workspaceId: germany.id } });
        await tx.brandKit.update({ where: { id: kit.id }, data: { availability: "workspaces" } });
      },
      { timeout: 20_000 }
    );
    await lockTaken;

    let settledEarly = false;
    const write = setWorkspaceDefaultBrandKit(austria.id, kit.id);
    const outcome = write.then(
      () => "saved",
      (error: unknown) => error
    );
    void outcome.then(() => (settledEarly = true));
    try {
      // Bounded wait for evidence that the write is blocked on the kit row, not a fixed delay: a write
      // that never takes the kit lock settles first, or never waits, and fails here.
      const deadline = Date.now() + 10_000;
      while (!(await isWaitingForRowLock())) {
        if (settledEarly) throw new Error("the write settled before the narrowing released the kit");
        if (Date.now() > deadline) throw new Error("the write never waited for the kit lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(settledEarly).toBe(false);
    } finally {
      release();
      await narrowing;
    }

    expect(await outcome).toBeInstanceOf(AuthorizationError);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: austria.id } })).defaultBrandKitId).toBe(
      austria.defaultBrandKitId
    );
  });
});
