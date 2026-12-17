import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { DefaultBrandKitOwnerChangedError } from "./kit-errors";
import { getSurveyBrandKit, getWorkspaceDefaultBrandKit, setWorkspaceDefaultBrandKit } from "./service";

/**
 * ENG-7663 against real PostgreSQL: changing the Workspace default kit decides the kit of the workspace's
 * new surveys only. Existing surveys keep the kit they are saved with (ADR-0067).
 */
const kitIdOf = async (surveyId: string) =>
  (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { brandKitId: true } }))
    .brandKitId;

describe("the Workspace default kit", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  test("new surveys start with the new default kit while existing surveys keep theirs", async () => {
    const germany = await createWorkspace(organizationId, { name: "AEG Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "AEG Austria" }, { workspaceLimit: null });
    const aegKit = germany.defaultBrandKitId!;
    const austriaKit = austria.defaultBrandKitId!;
    const before = await prisma.survey.create({ data: { name: "Service visit", workspaceId: germany.id } });
    expect(await kitIdOf(before.id)).toBe(aegKit);
    // A Workspace default kit must be available in its workspace.
    await prisma.brandKit.update({ where: { id: austriaKit }, data: { availability: "all" } });

    const result = await setWorkspaceDefaultBrandKit(germany.id, austriaKit);

    expect(result).toEqual({ organizationId, previousBrandKitId: aegKit });
    const after = await prisma.survey.create({ data: { name: "Repair", workspaceId: germany.id } });
    expect(await kitIdOf(after.id)).toBe(austriaKit);
    expect(await kitIdOf(before.id)).toBe(aegKit);
    expect(await getWorkspaceDefaultBrandKit(germany.id)).toMatchObject({
      id: austriaKit,
      name: "AEG Austria",
      isWorkspaceDefault: true,
    });
  });

  // The row is read raw under its lock; its updatedAt must compare equal to the one Prisma read earlier.
  test("a precondition from the caller's read applies, and a stale one is refused", async () => {
    const germany = await createWorkspace(organizationId, { name: "AEG Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "AEG Austria" }, { workspaceLimit: null });
    await prisma.brandKit.update({
      where: { id: austria.defaultBrandKitId! },
      data: { availability: "all" },
    });
    const { updatedAt } = await prisma.workspace.findUniqueOrThrow({
      where: { id: germany.id },
      select: { updatedAt: true },
    });

    await expect(
      setWorkspaceDefaultBrandKit(
        germany.id,
        austria.defaultBrandKitId!,
        new Date(updatedAt.getTime() - 1_000)
      )
    ).rejects.toBeInstanceOf(DefaultBrandKitOwnerChangedError);
    await expect(
      setWorkspaceDefaultBrandKit(germany.id, austria.defaultBrandKitId!, updatedAt)
    ).resolves.toMatchObject({ previousBrandKitId: germany.defaultBrandKitId });
  });

  /** Connections of this database that wait for a lock, as a default change blocked on the workspace does. */
  const lockWaiters = async (): Promise<number> => {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::INT AS "waiting" FROM pg_stat_activity
      WHERE "datname" = current_database() AND "wait_event_type" = 'Lock' AND "pid" <> pg_backend_pid()
    `;
    return waiting;
  };

  /** Bounded wait for `count` blocked connections, not a fixed delay. */
  const untilWaiting = async (count: number): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while ((await lockWaiters()) < count) {
      if (Date.now() > deadline)
        throw new Error(`fewer than ${String(count)} changes waited for the workspace`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  // The audit's previous value: two changes contending on the workspace must not both report the kit
  // that was the default before either ran.
  test("of two concurrent changes, the second reports the kit the first installed as previous", async () => {
    const germany = await createWorkspace(organizationId, { name: "AEG Germany" }, { workspaceLimit: null });
    const original = germany.defaultBrandKitId!;
    const aeg = await prisma.brandKit.create({
      data: { organizationId, name: "AEG", styling: { allowStyleOverwrite: true }, availability: "all" },
    });
    const pro = await prisma.brandKit.create({
      data: {
        organizationId,
        name: "Electrolux Professional",
        styling: { allowStyleOverwrite: true },
        availability: "all",
      },
    });

    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // Holds the workspace row, so both changes are in flight before either one reads it.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${germany.id} FOR NO KEY UPDATE`;
        locked();
        await released;
      },
      { timeout: 20_000 }
    );
    await lockTaken;

    let first: ReturnType<typeof setWorkspaceDefaultBrandKit> | undefined;
    let second: ReturnType<typeof setWorkspaceDefaultBrandKit> | undefined;
    try {
      first = setWorkspaceDefaultBrandKit(germany.id, aeg.id);
      await untilWaiting(1);
      second = setWorkspaceDefaultBrandKit(germany.id, pro.id);
      await untilWaiting(2);
    } finally {
      release();
      await holder;
    }

    expect((await first).previousBrandKitId).toBe(original);
    expect((await second).previousBrandKitId).toBe(aeg.id);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: germany.id } })).defaultBrandKitId).toBe(
      pro.id
    );
  });

  test("the editor reads the survey's own kit, and whether it is the workspace's default", async () => {
    const germany = await createWorkspace(organizationId, { name: "AEG Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "AEG Austria" }, { workspaceLimit: null });
    await prisma.brandKit.update({
      where: { id: austria.defaultBrandKitId! },
      data: { styling: { allowStyleOverwrite: false, brandColor: { light: "#d7000f" } } },
    });
    const survey = await prisma.survey.create({
      data: { name: "Partner days", workspaceId: germany.id, brandKitId: austria.defaultBrandKitId! },
    });

    expect(await getSurveyBrandKit(survey.id)).toMatchObject({
      id: austria.defaultBrandKitId,
      name: "AEG Austria",
      styling: { allowStyleOverwrite: false, brandColor: { light: "#d7000f" } },
      isWorkspaceDefault: false,
      customCss: null,
    });
  });
});
