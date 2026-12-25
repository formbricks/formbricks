import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { zTopicProcessingJob } from "@formbricks/api-v3-schemas";
import { prisma } from "@formbricks/database";
import { flushAfter } from "@/integration/after";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { startHubIntegrationReceiver } from "@/integration/hub-receiver";
import { callMcpTool, serveJwksFromAuthHandler, succeeded, toolText } from "@/integration/mcp-client";
import { createUser, grant, registerClient, signIn } from "@/integration/oauth-flow";
import { resetDb } from "@/integration/reset-db";
import { topicJob } from "@/integration/topic-job";
import { DEFAULT_FEATURES } from "@/modules/ee/license-check/lib/license-config";

vi.mock("@/modules/ee/license-check/lib/license", () => ({
  getEnterpriseLicense: () =>
    Promise.resolve({
      active: true,
      status: "active",
      features: { ...DEFAULT_FEATURES, feedbackDirectories: true, accessControl: true },
    }),
  getLicenseFeatures: () =>
    Promise.resolve({ ...DEFAULT_FEATURES, feedbackDirectories: true, accessControl: true }),
}));
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal())
);
beforeAll(serveJwksFromAuthHandler);
beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});
afterAll(async () => {
  await flushAfter();
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

test("OAuth job tools share public processing operations, write scope and private-job refusal", async () => {
  await createUser("topic-jobs@example.com", "Correct-Horse1", "Topic manager");
  const { cookie, userId } = await signIn("topic-jobs@example.com", "Correct-Horse1");
  const organization = await prisma.organization.create({
    data: { name: "Topic processing", isAISmartToolsEnabled: true },
  });
  await prisma.membership.create({
    data: { organizationId: organization.id, userId, role: "owner", accepted: true },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id, name: "Product" },
  });
  const dataset = await prisma.feedbackDirectory.create({
    data: { organizationId: organization.id, name: "Answers" },
  });
  await prisma.feedbackDirectoryWorkspace.create({
    data: { workspaceId: workspace.id, feedbackDirectoryId: dataset.id },
  });
  await synchronizeAuthzedIntegrationFixture();
  const token = await grant(
    cookie,
    await registerClient("Processing tools"),
    "feedbackRecords:write feedbackRecords:read"
  );
  const readToken = await grant(cookie, await registerClient("Read processing"), "feedbackRecords:read");
  const credential = { accessToken: token.access_token };
  const scope = { workspaceId: workspace.id, datasetId: dataset.id };
  const initialJob = { ...topicJob(dataset.id), kind: "initial" };
  const initialHub = await startHubIntegrationReceiver(null, 200, (request) =>
    request.method === "POST"
      ? {
          status: 202,
          body: {
            run: {
              id: initialJob.run_id,
              tenant_id: dataset.id,
              scope_type: "directory",
              params: { classification_job_id: initialJob.id },
            },
            in_progress: false,
          },
        }
      : { status: 200, body: initialJob }
  );
  try {
    const denied = await callMcpTool({ accessToken: readToken.access_token }, "generate_topics", scope);
    expect(succeeded(denied), toolText(denied)).toBe(false);
    expect(initialHub.calls).toHaveLength(0);
    const generated = await callMcpTool(credential, "generate_topics", scope);
    expect(succeeded(generated), toolText(generated)).toBe(true);
    expect(zTopicProcessingJob.parse(JSON.parse(toolText(generated)).data).id).toBe(initialJob.id);
    expect(initialHub.calls[0].body).toEqual({
      scope_type: "directory",
      tenant_id: dataset.id,
      actor_id: `user:${userId}`,
    });
    await flushAfter();
  } finally {
    await initialHub.close();
  }
  const job = topicJob(dataset.id);
  const hub = await startHubIntegrationReceiver(job);
  const call = async (name: string, input: Record<string, unknown>, auth = credential) => {
    const result = await callMcpTool(auth, name, input);
    await flushAfter();
    return result;
  };
  try {
    const refresh = { ...scope, treeId: job.tree_id, expectedRevision: 7, mutationId: randomUUID() };
    const result = await call("refresh_topics", refresh);
    expect(succeeded(result), toolText(result)).toBe(true);
    expect(zTopicProcessingJob.parse(JSON.parse(toolText(result)).data).id).toBe(job.id);
    expect(zTopicProcessingJob.parse(JSON.parse(toolText(result)).data).resumable).toBe(false);
    expect(hub.calls[0].body).toMatchObject({ tenant_id: dataset.id, actor_id: `user:${userId}` });
    expect(
      succeeded(
        await call("get_topic_job", { ...scope, jobId: job.id }, { accessToken: readToken.access_token })
      )
    ).toBe(true);
    const before = hub.calls.length;
    expect(succeeded(await call("refresh_topics", refresh, { accessToken: readToken.access_token }))).toBe(
      false
    );
    expect(hub.calls).toHaveLength(before);
    const resumed = await call("resume_topic_job", {
      ...scope,
      jobId: job.id,
      expectedRevision: 7,
      mutationId: randomUUID(),
    });
    expect(succeeded(resumed), toolText(resumed)).toBe(true);
    expect(hub.calls.at(-1)?.url.pathname).toBe(`/v1/taxonomy/jobs/${job.id}/resume`);
    expect(hub.calls.at(-1)?.body).toMatchObject({ tenant_id: dataset.id, actor_id: `user:${userId}` });
  } finally {
    await hub.close();
  }
  const weekly = await startHubIntegrationReceiver({
    job_id: null,
    tree_id: null,
    completed_at: null,
    topics: [],
    next_after: null,
  });
  try {
    const result = await call("get_weekly_topic_additions", scope, { accessToken: readToken.access_token });
    expect(succeeded(result), toolText(result)).toBe(true);
    expect(weekly.calls[0].url.searchParams.get("tenant_id")).toBe(dataset.id);
  } finally {
    await weekly.close();
  }
  const policy = await startHubIntegrationReceiver({
    tenant_id: dataset.id,
    updated_at: "2026-12-11T01:02:03.123456Z",
    settings: { taxonomy_automation_enabled: true },
  });
  try {
    expect(
      succeeded(await call("get_topic_automation", scope, { accessToken: readToken.access_token }))
    ).toBe(true);
    const before = policy.calls.length;
    expect(
      succeeded(
        await call(
          "set_topic_automation",
          { ...scope, enabled: true, expectedUpdatedAt: "2026-12-11T01:02:03.123456Z" },
          { accessToken: readToken.access_token }
        )
      )
    ).toBe(false);
    expect(policy.calls).toHaveLength(before);
    const result = await call("set_topic_automation", {
      ...scope,
      enabled: true,
      expectedUpdatedAt: "2026-12-11T01:02:03.123456Z",
    });
    expect(succeeded(result), toolText(result)).toBe(true);
    expect(policy.calls.at(-1)?.body).toEqual({
      taxonomy_automation_enabled: true,
      taxonomy_automation_expected_updated_at: "2026-12-11T01:02:03.123456Z",
    });
  } finally {
    await policy.close();
  }
  const stalePolicy = await startHubIntegrationReceiver(
    {
      type: "about:blank",
      title: "Conflict",
      status: 409,
      detail: "Topic automation changed; reload the current policy before retrying",
      code: "conflict",
    },
    409
  );
  try {
    const result = await call("set_topic_automation", {
      ...scope,
      enabled: false,
      expectedUpdatedAt: "2026-12-11T01:02:03.123456Z",
    });
    expect(succeeded(result)).toBe(false);
    expect(toolText(result)).toContain("reload the current policy");
    expect(stalePolicy.calls).toHaveLength(1);
  } finally {
    await stalePolicy.close();
  }
  await prisma.organization.update({
    where: { id: organization.id },
    data: { isAISmartToolsEnabled: false },
  });
  const pausedHub = await startHubIntegrationReceiver(job);
  try {
    for (const [name, input] of [
      ["generate_topics", scope],
      ["refresh_topics", { ...scope, treeId: job.tree_id, expectedRevision: 7, mutationId: randomUUID() }],
      ["resume_topic_job", { ...scope, jobId: job.id, expectedRevision: 7, mutationId: randomUUID() }],
      ["set_topic_automation", { ...scope, enabled: true, expectedUpdatedAt: null }],
    ] as const) {
      const denied = await call(name, input);
      expect(succeeded(denied), toolText(denied)).toBe(false);
      expect(toolText(denied)).toContain("AI is turned off");
    }
    expect(pausedHub.calls).toHaveLength(0);
    expect(succeeded(await call("get_topic_job", { ...scope, jobId: job.id }))).toBe(true);
  } finally {
    await pausedHub.close();
  }
  await prisma.organization.update({ where: { id: organization.id }, data: { isAISmartToolsEnabled: true } });
  const privateJob = { ...topicJob(dataset.id), kind: "draft" };
  const privateHub = await startHubIntegrationReceiver(privateJob);
  try {
    expect(succeeded(await call("get_topic_job", { ...scope, jobId: privateJob.id }))).toBe(false);
    expect(
      succeeded(
        await call("resume_topic_job", {
          ...scope,
          jobId: privateJob.id,
          expectedRevision: 7,
          mutationId: randomUUID(),
        })
      )
    ).toBe(false);
    expect(privateHub.calls.every((item) => item.method === "GET")).toBe(true);
  } finally {
    await privateHub.close();
  }
});
