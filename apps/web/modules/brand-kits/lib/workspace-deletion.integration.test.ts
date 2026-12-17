import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { deleteWorkspaceFilesBestEffort } from "@/modules/storage/service";
import { createWorkspace, deleteWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { BrandKitImageLocationError } from "./kit-errors";
import { deleteBrandKitFilesBestEffort, isBrandKitImageFile } from "./kit-storage";
import { updateBrandKit } from "./kits";

// The bucket is not part of this suite; what matters is which files are asked to go, and which to stay.
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
}));
vi.mock("@/modules/storage/service", () => ({ deleteWorkspaceFilesBestEffort: vi.fn() }));

/**
 * Review fix 8 against real PostgreSQL: deleting a workspace deletes the kits it leaves available nowhere
 * and used by nothing — they would only count toward the plan limit — and keeps every other kit.
 */
describe("deleting a workspace", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  const kitOnlyIn = (name: string, workspaceId: string) =>
    prisma.brandKit.create({
      data: {
        organizationId,
        name,
        styling: { allowStyleOverwrite: true },
        availability: "workspaces",
        workspaces: { create: { workspaceId } },
      },
    });
  const exists = async (id: string) => (await prisma.brandKit.count({ where: { id } })) > 0;

  test("deletes the kits it leaves available nowhere and unused, and keeps the others", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const germanyFresh = germany.defaultBrandKitId!;
    const onlyGermany = await kitOnlyIn("Only Germany", germany.id);
    // A copy into Austria kept its kit, which is not available there (ADR-0067).
    const usedInAustria = await kitOnlyIn("Used in Austria", germany.id);
    await prisma.survey.create({
      data: { name: "Copied", workspaceId: austria.id, brandKitId: usedInAustria.id },
    });
    const orgDefault = await kitOnlyIn("Organization default", germany.id);
    await prisma.organization.update({
      where: { id: organizationId },
      data: { defaultBrandKitId: orgDefault.id },
    });
    const alsoAustria = await kitOnlyIn("Also Austria", germany.id);
    await prisma.brandKitWorkspace.create({ data: { brandKitId: alsoAustria.id, workspaceId: austria.id } });
    const everywhere = await prisma.brandKit.create({
      data: {
        organizationId,
        name: "Everywhere",
        styling: { allowStyleOverwrite: true },
        availability: "all",
      },
    });

    await deleteWorkspace(germany.id);

    expect(await exists(germanyFresh)).toBe(false);
    expect(await exists(onlyGermany.id)).toBe(false);
    expect(await exists(usedInAustria.id)).toBe(true);
    expect(await exists(orgDefault.id)).toBe(true);
    expect(await exists(alsoAustria.id)).toBe(true);
    expect(await exists(everywhere.id)).toBe(true);
    expect(await exists(austria.defaultBrandKitId!)).toBe(true);
    expect(
      vi
        .mocked(deleteBrandKitFilesBestEffort)
        .mock.calls.map(([id]) => id)
        .sort()
    ).toEqual([germanyFresh, onlyGermany.id].sort());
  });

  test("keeps the files filed under it that a surviving kit still shows, and serves them for the kit", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    // An upgraded kit: its logo was uploaded under Germany; the kit is now also available in Austria.
    const upgraded = await kitOnlyIn("Germany kit", germany.id);
    await prisma.brandKitWorkspace.create({ data: { brandKitId: upgraded.id, workspaceId: austria.id } });
    await prisma.brandKit.update({
      where: { id: upgraded.id },
      data: {
        logo: { url: `https://app.example.com/storage/${germany.id}/public/logo--fid--1.png` },
        styling: {
          allowStyleOverwrite: true,
          background: { bg: `/storage/${germany.id}/public/bg--fid--2.jpg`, bgType: "upload" },
        },
      },
    });
    // A kit deleted with Germany shows a file that therefore goes.
    const onlyGermany = await kitOnlyIn("Only Germany", germany.id);
    await prisma.brandKit.update({
      where: { id: onlyGermany.id },
      data: { faviconUrl: `/storage/${germany.id}/public/favicon--fid--3.ico` },
    });

    await deleteWorkspace(germany.id);

    expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ id: germany.id }),
      new Set([`${germany.id}/public/logo--fid--1.png`, `${germany.id}/public/bg--fid--2.jpg`])
    );
    expect(await isBrandKitImageFile(germany.id, "logo--fid--1.png")).toBe(true);
    expect(await isBrandKitImageFile(germany.id, "favicon--fid--3.ico")).toBe(false);
    // Served by key from the files the deletion recorded, never by scanning kits (CodeRabbit 4765585404).
    expect(
      await prisma.brandKitRetainedFile.findMany({
        select: { storageKey: true, brandKitId: true },
        orderBy: { storageKey: "asc" },
      })
    ).toEqual([
      { storageKey: `${germany.id}/public/bg--fid--2.jpg`, brandKitId: upgraded.id },
      { storageKey: `${germany.id}/public/logo--fid--1.png`, brandKitId: upgraded.id },
    ]);

    // Once the kit no longer shows a kept file, it is no longer served; deleting the kit drops its records.
    await prisma.brandKit.update({ where: { id: upgraded.id }, data: { logo: Prisma.DbNull } });
    expect(await isBrandKitImageFile(germany.id, "logo--fid--1.png")).toBe(false);
    expect(await isBrandKitImageFile(germany.id, "bg--fid--2.jpg")).toBe(true);
    await prisma.brandKit.delete({ where: { id: upgraded.id } });
    expect(await prisma.brandKitRetainedFile.count()).toBe(0);
  });

  /**
   * CodeRabbit 4765585426: a kit save that names a workspace's file and that workspace's deletion run at
   * the same time. Either order ends with the file kept for the kit, or the save refused: never a kit
   * showing a file the deletion removed. A third transaction holds a row one of them needs, so the
   * interleaving is forced rather than left to timing.
   */
  test("keeps a file a surviving kit shows as its email logo, as the upgrade gives it the organization's", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const emailLogo = `/storage/${germany.id}/public/email--fid--4.png`;
    await prisma.brandKit.update({
      where: { id: austria.defaultBrandKitId! },
      data: { email: { logo: { type: "custom", url: emailLogo }, footer: `<p>${emailLogo}x</p>` } },
    });

    await deleteWorkspace(germany.id);

    expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({ id: germany.id }),
      new Set([`${germany.id}/public/email--fid--4.png`])
    );
    expect(await isBrandKitImageFile(germany.id, "email--fid--4.png")).toBe(true);
  });

  describe("while a kit save names one of its files", () => {
    const waitingForLocks = async (): Promise<number> => {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::INT AS "waiting" FROM pg_locks l
        JOIN pg_stat_activity a ON a."pid" = l."pid"
        WHERE NOT l."granted" AND a."datname" = current_database() AND a."pid" <> pg_backend_pid()
      `;
      return waiting;
    };
    const untilWaiting = async (count: number) => {
      const deadline = Date.now() + 10_000;
      while ((await waitingForLocks()) < count) {
        if (Date.now() > deadline) throw new Error(`fewer than ${count} transactions ever waited`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    /** Holds the rows `lock` locks in a transaction of its own until `release` is called. */
    const hold = async (lock: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      let taken!: () => void;
      const lockTaken = new Promise<void>((resolve) => (taken = resolve));
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const holding = prisma.$transaction(
        async (tx) => {
          await lock(tx);
          taken();
          await released;
        },
        { timeout: 30_000 }
      );
      await lockTaken;
      return async () => {
        release();
        await holding;
      };
    };
    const settle = (promise: Promise<unknown>) =>
      promise.then(
        () => "done",
        (error: unknown) => error
      );

    test("a deletion that holds the workspace first makes the save wait, then refuse the file", async () => {
      const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
      await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
      const kit = await prisma.brandKit.create({
        data: {
          organizationId,
          name: "Everywhere",
          styling: { allowStyleOverwrite: true },
          availability: "all",
        },
      });
      const survey = await prisma.survey.create({
        data: { name: "Germany survey", workspaceId: germany.id },
      });
      // The deletion takes the workspace row, then waits on this survey row its cascade deletes.
      const releaseSurvey = await hold(
        (tx) => tx.$queryRaw`SELECT "id" FROM "Survey" WHERE "id" = ${survey.id} FOR UPDATE`
      );
      const deletion = settle(deleteWorkspace(germany.id));
      await untilWaiting(1);
      const save = settle(
        updateBrandKit({
          organizationId,
          brandKitId: kit.id,
          logo: { url: `/storage/${germany.id}/public/logo--fid--9.png` },
        })
      );
      await untilWaiting(2);

      await releaseSurvey();

      expect(await deletion).toBe("done");
      expect(await save).toEqual(new BrandKitImageLocationError("logo"));
      expect((await prisma.brandKit.findUniqueOrThrow({ where: { id: kit.id } })).logo).toBeNull();
    });

    test("a save that holds the workspace first commits, and the deletion then keeps the file for the kit", async () => {
      const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
      await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
      const kit = await prisma.brandKit.create({
        data: {
          organizationId,
          name: "Everywhere",
          styling: { allowStyleOverwrite: true },
          availability: "all",
        },
      });
      const file = `${germany.id}/public/logo--fid--9.png`;
      // The save takes the workspace row FOR KEY SHARE, then waits on the kit row held here.
      const releaseKit = await hold(
        (tx) => tx.$queryRaw`SELECT "id" FROM "BrandKit" WHERE "id" = ${kit.id} FOR UPDATE`
      );
      const save = settle(
        updateBrandKit({ organizationId, brandKitId: kit.id, logo: { url: `/storage/${file}` } })
      );
      await untilWaiting(1);
      const deletion = settle(deleteWorkspace(germany.id));
      await untilWaiting(2);

      await releaseKit();

      expect(await save).toBe("done");
      expect(await deletion).toBe("done");
      expect(deleteWorkspaceFilesBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({ id: germany.id }),
        new Set([file])
      );
      expect(await isBrandKitImageFile(germany.id, "logo--fid--9.png")).toBe(true);
    });

    test("a file of another organization's workspace is refused", async () => {
      const kit = await prisma.brandKit.create({
        data: {
          organizationId,
          name: "Everywhere",
          styling: { allowStyleOverwrite: true },
          availability: "all",
        },
      });
      const other = (await prisma.organization.create({ data: { name: "Other" } })).id;
      const elsewhere = await createWorkspace(other, { name: "Elsewhere" }, { workspaceLimit: null });

      await expect(
        updateBrandKit({
          organizationId,
          brandKitId: kit.id,
          isRemoveBrandingAllowed: true,
          faviconUrl: `/storage/${elsewhere.id}/public/favicon.ico`,
        })
      ).rejects.toEqual(new BrandKitImageLocationError("faviconUrl"));
    });
  });
});
