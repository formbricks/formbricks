import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import {
  removeKnowledgeGraphRelationshipsForPreviousSchema,
  synchronizeAuthzedIntegrationFixture,
} from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { can } from "@/lib/authorization";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { getKnowledgeGraphs } from "@/modules/ee/knowledge-graphs/lib/service";

test("the previous real schema denies graph access, drains new events and preserves workspace access until schema repair", async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Rolling graph upgrade" } });
  const owner = await prisma.user.create({ data: { name: "Owner", email: "rolling@graph-auth.test" } });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId: owner.id, role: "owner", accepted: true },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Existing workspace" },
  });
  const [graph] = await getKnowledgeGraphs(organization.id);
  const key = await prisma.apiKey.create({
    data: {
      organizationId: organization.id,
      label: "Rolling graph key",
      hashedKey: "synthetic-rolling-key",
      organizationAccess: { accessControl: { read: false, write: false } },
    },
  });
  await synchronizeAuthzedIntegrationFixture();
  const keyActor = { type: "apiKey", id: key.id } as const;
  expect(await can(keyActor, "knowledgeGraph.read", { type: "knowledgeGraph", id: graph.id })).toBe(false);
  const client = getAuthzedClient();
  const actor = { type: "user", id: owner.id } as const;
  const graphResource = { type: "knowledgeGraph", id: graph.id } as const;
  expect(await can(actor, "knowledgeGraph.read", graphResource)).toBe(true);
  await removeKnowledgeGraphRelationshipsForPreviousSchema();
  try {
    await client.writeSchema(
      await readFile(new URL("../../integration/fixtures/authzed-schema-6.1.zed", import.meta.url), "utf8")
    );
    expect(await can(actor, "knowledgeGraph.read", graphResource)).toBe(false);
    expect(
      await can(actor, "knowledgeGraphOrganization.create", {
        type: "knowledgeGraphOrganization",
        id: organization.id,
      })
    ).toBe(false);
    expect(await can(keyActor, "knowledgeGraph.read", graphResource)).toBe(false);
    // A Knowledge Graphs flag saved while the previous schema is live must not dead-letter the key's event.
    await prisma.apiKey.update({
      where: { id: key.id },
      data: {
        organizationAccess: {
          accessControl: { read: false, write: false },
          knowledgeGraphs: { read: true, write: false },
        },
      },
    });
    expect(await can(keyActor, "knowledgeGraph.read", graphResource)).toBe(false);
    await prisma.knowledgeGraph.update({
      where: { id: graph.id },
      data: { organizationId: organization.id },
    });
    expect(await drainAuthzedOutbox()).toMatchObject({ status: "drained", failed: 0, deadLettered: 0 });
    expect(await can(actor, "workspace.read", { type: "workspace", id: workspace.id })).toBe(true);
  } finally {
    await client.writeSchema(
      await readFile(new URL("../../../../authzed/schema.zed", import.meta.url), "utf8")
    );
  }
  await synchronizeAuthzedIntegrationFixture();
  expect(await can(keyActor, "knowledgeGraph.read", graphResource)).toBe(true);
  expect(await can(keyActor, "knowledgeGraph.manage", graphResource)).toBe(false);
  expect(
    await can(keyActor, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(false);
  expect(await can(actor, "knowledgeGraph.read", graphResource)).toBe(true);
  expect(
    await can(actor, "knowledgeGraphOrganization.create", {
      type: "knowledgeGraphOrganization",
      id: organization.id,
    })
  ).toBe(true);
});
