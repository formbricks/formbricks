import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { createWorkflowsService } from "@formbricks/workflows/server";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { workflowBrandKitStore } from "./brand-kit-store";

/**
 * ADR 0097 against real PostgreSQL: a workflow save stores a brand kit on each Send email step, the
 * Workspace default kit when the step has none, and refuses a kit not available in the workspace.
 */
describe("Send email steps' brand kits on a workflow save", () => {
  const service = createWorkflowsService({
    prisma,
    webhookTokens: { issue: () => ({ hash: "hash", encrypted: "encrypted" }), reveal: () => "token" },
    brandKits: workflowBrandKitStore,
  });

  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  /** One Send email step per kit given, in that order. */
  const definitionWithKits = (...brandKitIds: (string | undefined)[]): TWorkflowDefinition => {
    const ids = brandKitIds.map((_, index) => (index === 0 ? "email" : `email-${index.toString()}`));
    return {
      schemaVersion: 1,
      trigger: {
        id: "trigger",
        type: "trigger",
        triggerType: "webhook",
        config: {},
      },
      nodes: brandKitIds.map((brandKitId, index) => ({
        id: ids[index],
        type: "action",
        actionType: "send_email",
        config: {
          to: "",
          from: "team@example.com",
          replyTo: [],
          subject: "Thanks",
          body: "<p>Thanks</p>",
          attachResponseData: false,
          ...(brandKitId ? { brandKitId } : {}),
        },
      })),
      edges: ["trigger", ...ids].slice(0, -1).map((source, index) => ({
        id: `${source}-${ids[index]}`,
        source,
        target: ids[index],
      })),
      entryNodeId: "trigger",
    };
  };
  const definitionWithKit = (brandKitId?: string): TWorkflowDefinition => definitionWithKits(brandKitId);

  const storedKit = async (workflowId: string) => {
    const { definition } = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    const [node] = (definition as TWorkflowDefinition).nodes;
    return node.type === "action" && node.actionType === "send_email" ? node.config.brandKitId : null;
  };

  test("a step without a kit gets the Workspace default kit, which a later default change leaves", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const workflow = await service.createWorkflow(
      { workspaceId: germany.id, name: "Thanks", definition: definitionWithKit() },
      { createdBy: null }
    );

    const other = await prisma.brandKit.create({
      data: { organizationId, name: "AEG", styling: { allowStyleOverwrite: true } },
    });
    await prisma.workspace.update({ where: { id: germany.id }, data: { defaultBrandKitId: other.id } });

    expect(await storedKit(workflow.id)).toBe(germany.defaultBrandKitId);
  });

  test("a picked kit available in the workspace is stored", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.create({
      data: { organizationId, name: "AEG", styling: { allowStyleOverwrite: true } },
    });
    const workflow = await service.createWorkflow(
      { workspaceId: germany.id, name: "Thanks", definition: definitionWithKit() },
      { createdBy: null }
    );

    await service.updateWorkflow(
      { workflowId: workflow.id, workspaceId: germany.id },
      { definition: definitionWithKit(kit.id), storedDefinition: workflow.definition }
    );

    expect(await storedKit(workflow.id)).toBe(kit.id);
  });

  test("a kit narrowed to another workspace, or of another organization, is refused and nothing is written", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const austria = await createWorkspace(organizationId, { name: "Austria" }, { workspaceLimit: null });
    const narrowed = await prisma.brandKit.create({
      data: {
        organizationId,
        name: "AEG",
        styling: { allowStyleOverwrite: true },
        availability: "workspaces",
        workspaces: { create: { workspaceId: austria.id } },
      },
    });
    const elsewhere = await createWorkspace(
      (await prisma.organization.create({ data: { name: "Other" } })).id,
      { name: "Elsewhere" },
      { workspaceLimit: null }
    );
    const workflow = await service.createWorkflow(
      { workspaceId: germany.id, name: "Thanks", definition: definitionWithKit() },
      { createdBy: null }
    );

    for (const brandKitId of [narrowed.id, elsewhere.defaultBrandKitId]) {
      await expect(
        service.updateWorkflow(
          { workflowId: workflow.id, workspaceId: germany.id },
          { definition: definitionWithKit(brandKitId), storedDefinition: workflow.definition }
        )
      ).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      service.createWorkflow(
        { workspaceId: germany.id, name: "Thanks", definition: definitionWithKit(narrowed.id) },
        { createdBy: null }
      )
    ).rejects.toMatchObject({ status: 400 });

    expect(await storedKit(workflow.id)).toBe(germany.defaultBrandKitId);
    expect(await prisma.workflow.count()).toBe(1);
  });

  /** Whether some other connection of this database waits for a row lock, as a save blocked on a kit does. */
  const isWaitingForRowLock = async (): Promise<boolean> => {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::INT AS "waiting" FROM pg_locks l
      JOIN pg_stat_activity a ON a."pid" = l."pid"
      WHERE NOT l."granted" AND a."datname" = current_database() AND a."pid" <> pg_backend_pid()
    `;
    return waiting > 0;
  };

  test("a save locks its kits in id order, as a kit delete does, so the two never deadlock", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const [first, second] = (
      await Promise.all(
        ["AEG", "Zanussi"].map((name) =>
          prisma.brandKit.create({ data: { organizationId, name, styling: { allowStyleOverwrite: true } } })
        )
      )
    )
      .map(({ id }) => id)
      .sort((a, b) => a.localeCompare(b));
    const workflow = await service.createWorkflow(
      { workspaceId: germany.id, name: "Thanks", definition: definitionWithKit() },
      { createdBy: null }
    );

    let firstLocked!: () => void;
    const firstLockTaken = new Promise<void>((resolve) => (firstLocked = resolve));
    let saveWaits!: () => void;
    const saveWaiting = new Promise<void>((resolve) => (saveWaits = resolve));
    // What a delete of `first` replaced by `second` does (`lockKitAndReplacement`): both FOR UPDATE, in id
    // order; here with a pause between them, while the save starts. Bounded, so a save that took `second`
    // first fails this test on a lock timeout instead of hanging it.
    const deletion = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
        await tx.$queryRaw`SELECT "id" FROM "BrandKit" WHERE "id" = ${first} FOR UPDATE`;
        firstLocked();
        await saveWaiting;
        await tx.$queryRaw`SELECT "id" FROM "BrandKit" WHERE "id" = ${second} FOR UPDATE`;
      },
      { timeout: 20_000 }
    );
    await firstLockTaken;

    // The steps name the kits against id order, so a save that locked them step by step would take
    // `second` and then wait for `first`.
    const save = service.updateWorkflow(
      { workflowId: workflow.id, workspaceId: germany.id },
      { definition: definitionWithKits(second, first), storedDefinition: workflow.definition }
    );
    const saved = save.then(
      () => "saved",
      (error: unknown) => error
    );
    try {
      const deadline = Date.now() + 10_000;
      while (!(await isWaitingForRowLock())) {
        if (Date.now() > deadline) throw new Error("the save never waited for the kit lock");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      saveWaits();
    }

    await expect(deletion).resolves.toBeUndefined();
    expect(await saved).toBe("saved");
  });
});
