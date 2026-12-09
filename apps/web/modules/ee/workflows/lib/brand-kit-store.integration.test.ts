import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { createWorkflowsService } from "@formbricks/workflows/server";
import { resetDb } from "@/integration/reset-db";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { workflowBrandKitStore } from "./brand-kit-store";

/**
 * ADR 0096 against real PostgreSQL: a workflow save stores a brand kit on each Send email step, the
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

  const definitionWithKit = (brandKitId?: string): TWorkflowDefinition => ({
    schemaVersion: 1,
    trigger: {
      id: "trigger",
      type: "trigger",
      triggerType: "webhook",
      config: {},
    },
    nodes: [
      {
        id: "email",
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
      },
    ],
    edges: [{ id: "trigger-email", source: "trigger", target: "email" }],
    entryNodeId: "trigger",
  });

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

    const other = await prisma.brandKit.create({ data: { organizationId, name: "AEG", styling: {} } });
    await prisma.workspace.update({ where: { id: germany.id }, data: { defaultBrandKitId: other.id } });

    expect(await storedKit(workflow.id)).toBe(germany.defaultBrandKitId);
  });

  test("a picked kit available in the workspace is stored", async () => {
    const germany = await createWorkspace(organizationId, { name: "Germany" }, { workspaceLimit: null });
    const kit = await prisma.brandKit.create({ data: { organizationId, name: "AEG", styling: {} } });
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
        styling: {},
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
});
