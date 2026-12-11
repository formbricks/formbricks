import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { startHubIntegrationReceiver } from "@/integration/hub-receiver";
import { cleanups, fixture } from "@/integration/topic-fixture";
import { topicJob } from "@/integration/topic-job";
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

test("a manager generates the first tree through the public wrapper with server-derived authority", async () => {
  const f = await fixture();
  const key = await createApiKey(f.organization.id, f.user.id, {
    label: "Initial generation manager",
    organizationAccess: { accessControl: { read: false, write: false } },
    workspacePermissions: [{ workspaceId: f.workspace.id, permission: "manage" }],
  });
  await synchronizeAuthzedIntegrationFixture();
  const job = { ...topicJob(f.dataset.id), kind: "initial" };
  const hub = await startHubIntegrationReceiver(null, 200, (call) =>
    call.method === "POST"
      ? {
          status: 202,
          body: {
            run: {
              id: job.run_id,
              tenant_id: f.dataset.id,
              scope_type: "directory",
              params: { classification_job_id: job.id },
            },
            in_progress: false,
          },
        }
      : { status: 200, body: job }
  );
  cleanups.push(hub.close);
  const input = { workspaceId: f.workspace.id, datasetId: f.dataset.id };
  const { POST } = await import("../generate/route");
  const send = (body: unknown) =>
    POST(
      new NextRequest("http://localhost:3000/api/v3/taxonomy/generate", {
        method: "POST",
        headers: { "x-api-key": key.actualKey, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({}) }
    );
  const response = await send(input);
  expect(response.status).toBe(202);
  const { tenant_id: _tenant, ...publicJob } = job;
  expect((await response.json()).data).toEqual(publicJob);
  expect(hub.calls).toHaveLength(2);
  expect(hub.calls[0].url.pathname).toBe("/v1/taxonomy/runs");
  expect(hub.calls[0].body).toEqual({
    scope_type: "directory",
    tenant_id: f.dataset.id,
    actor_id: `apiKey:${key.id}`,
  });
  expect(hub.calls[1].url.searchParams.get("tenant_id")).toBe(f.dataset.id);
  expect((await send({ ...input, actor_id: "forged" })).status).toBe(400);
  expect(hub.calls).toHaveLength(2);
  await prisma.organization.update({
    where: { id: f.organization.id },
    data: { isAISmartToolsEnabled: false },
  });
  expect((await send(input)).status).toBe(403);
  expect(hub.calls).toHaveLength(2);
});
