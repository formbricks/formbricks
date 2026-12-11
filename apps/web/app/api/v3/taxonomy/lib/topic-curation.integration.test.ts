import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { zTopicMutation } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { startHubIntegrationReceiver } from "@/integration/hub-receiver";
import { cleanups, fixture } from "@/integration/topic-fixture";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  IS_FORMBRICKS_CLOUD: true,
}));
vi.mock("@/modules/entitlements/lib/provider", async () => ({
  getOrganizationEntitlementsContext: (await import("@/integration/topic-fixture")).topicEntitlements,
}));
vi.mock("@/modules/ee/license-check/lib/license", async () => ({
  getEnterpriseLicense: (await import("@/integration/topic-fixture")).topicEnterpriseLicense,
}));

const managedFixture = async () => {
  const f = await fixture();
  const key = await createApiKey(f.organization.id, f.user.id, {
    label: "Topic manager",
    organizationAccess: { accessControl: { read: false, write: false } },
    workspacePermissions: [{ workspaceId: f.workspace.id, permission: "manage" }],
  });
  await synchronizeAuthzedIntegrationFixture();
  return { ...f, key };
};

test("the public move route preserves the subtree target and forwards only authorized curation input", async () => {
  const f = await managedFixture();
  const topicId = randomUUID();
  const input = {
    workspaceId: f.workspace.id,
    datasetId: f.dataset.id,
    parentId: randomUUID(),
    expectedRevision: 7,
    mutationId: randomUUID(),
  };
  const hub = await startHubIntegrationReceiver({
    revision: 8,
    node: {
      id: topicId,
      run_id: randomUUID(),
      parent_id: input.parentId,
      label: "Existing topic",
      node_type: "branch",
      level: 2,
      sort_order: 0,
    },
  });
  cleanups.push(hub.close);
  const { POST } = await import("../topics/[topicId]/move/route");
  const response = await POST(
    new NextRequest(`http://localhost:3000/api/v3/taxonomy/topics/${topicId}/move`, {
      method: "POST",
      headers: { "x-api-key": f.key.actualKey, "content-type": "application/json" },
      body: JSON.stringify(input),
    }),
    { params: Promise.resolve({ topicId }) }
  );
  expect(response.status).toBe(200);
  expect(zTopicMutation.parse((await response.json()).data)).toEqual({ topic_id: topicId, revision: 8 });
  expect(hub.calls).toHaveLength(1);
  expect(hub.calls[0].method).toBe("POST");
  expect(hub.calls[0].url.pathname).toBe(`/v1/taxonomy/topics/${topicId}/move`);
  expect(hub.calls[0].body).toEqual({
    tenant_id: f.dataset.id,
    actor_id: `apiKey:${f.key.id}`,
    parent_id: input.parentId,
    expected_revision: 7,
    mutation_id: input.mutationId,
  });
});

test("the public merge route keeps the destination identity and forwards the source separately", async () => {
  const f = await managedFixture();
  const topicId = randomUUID();
  const input = {
    workspaceId: f.workspace.id,
    datasetId: f.dataset.id,
    targetId: randomUUID(),
    expectedRevision: 7,
    mutationId: randomUUID(),
  };
  const hub = await startHubIntegrationReceiver({
    revision: 8,
    node: {
      id: input.targetId,
      run_id: randomUUID(),
      parent_id: randomUUID(),
      label: "Surviving topic",
      node_type: "branch",
      level: 2,
      sort_order: 0,
    },
  });
  cleanups.push(hub.close);
  const { POST } = await import("../topics/[topicId]/merge/route");
  const response = await POST(
    new NextRequest(`http://localhost:3000/api/v3/taxonomy/topics/${topicId}/merge`, {
      method: "POST",
      headers: { "x-api-key": f.key.actualKey, "content-type": "application/json" },
      body: JSON.stringify(input),
    }),
    { params: Promise.resolve({ topicId }) }
  );
  expect(response.status).toBe(200);
  expect(zTopicMutation.parse((await response.json()).data)).toEqual({
    topic_id: input.targetId,
    revision: 8,
  });
  expect(hub.calls).toHaveLength(1);
  expect(hub.calls[0].method).toBe("POST");
  expect(hub.calls[0].url.pathname).toBe(`/v1/taxonomy/topics/${topicId}/merge`);
  expect(hub.calls[0].body).toEqual({
    tenant_id: f.dataset.id,
    actor_id: `apiKey:${f.key.id}`,
    target_id: input.targetId,
    expected_revision: 7,
    mutation_id: input.mutationId,
  });
});

test("the public remove route sends a scoped retry-safe DELETE without caller-selected authority", async () => {
  const f = await managedFixture();
  const topicId = randomUUID();
  const input = {
    workspaceId: f.workspace.id,
    datasetId: f.dataset.id,
    expectedRevision: 7,
    mutationId: randomUUID(),
  };
  const hub = await startHubIntegrationReceiver({
    revision: 8,
    node: {
      id: topicId,
      run_id: randomUUID(),
      parent_id: randomUUID(),
      label: "Removed topic",
      node_type: "branch",
      level: 2,
      sort_order: 0,
    },
  });
  cleanups.push(hub.close);
  const { DELETE } = await import("../topics/[topicId]/route");
  const response = await DELETE(
    new NextRequest(`http://localhost:3000/api/v3/taxonomy/topics/${topicId}`, {
      method: "DELETE",
      headers: { "x-api-key": f.key.actualKey, "content-type": "application/json" },
      body: JSON.stringify(input),
    }),
    { params: Promise.resolve({ topicId }) }
  );
  expect(response.status).toBe(200);
  expect(zTopicMutation.parse((await response.json()).data)).toEqual({ topic_id: topicId, revision: 8 });
  expect(hub.calls).toHaveLength(1);
  expect(hub.calls[0].method).toBe("DELETE");
  expect(hub.calls[0].url.pathname).toBe(`/v1/taxonomy/topics/${topicId}`);
  expect(hub.calls[0].body).toEqual({
    tenant_id: f.dataset.id,
    actor_id: `apiKey:${f.key.id}`,
    expected_revision: 7,
    mutation_id: input.mutationId,
  });
});

test("adding a second workspace removes an existing API key's Topic mutation access", async () => {
  const f = await managedFixture();
  const second = await prisma.workspace.create({
    data: { organizationId: f.organization.id, name: "Shared workspace" },
  });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { workspaceId: second.id, feedbackDirectoryId: f.dataset.id },
  });
  await synchronizeAuthzedIntegrationFixture();
  const hub = await startHubIntegrationReceiver({});
  cleanups.push(hub.close);
  const { POST } = await import("../topics/[topicId]/move/route");
  const topicId = randomUUID();
  const response = await POST(
    new NextRequest(`http://localhost:3000/api/v3/taxonomy/topics/${topicId}/move`, {
      method: "POST",
      headers: { "x-api-key": f.key.actualKey, "content-type": "application/json" },
      body: JSON.stringify({
        workspaceId: f.workspace.id,
        datasetId: f.dataset.id,
        parentId: randomUUID(),
        expectedRevision: 1,
        mutationId: randomUUID(),
      }),
    }),
    { params: Promise.resolve({ topicId }) }
  );
  expect(response.status).toBe(403);
  expect(hub.calls).toHaveLength(0);
});
