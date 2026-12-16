import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { enqueueWebhookDeliveryJob } from "@formbricks/jobs";
import { GET as readV3Response } from "@/app/api/v3/responses/[responseId]/route";
import { GET as listV3Responses } from "@/app/api/v3/responses/route";
import { type TApiOwner, callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { getResponse, getResponseSnapshotForPipeline, getResponses } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { buildWorkflowResponseRunData } from "@/modules/ee/workflows/lib/response-variables";
import { processResponsePipelineJob } from "@/modules/response-pipeline/lib/process-response-pipeline-job";
import { buildWebhookDeliveryBody } from "@/modules/response-pipeline/lib/process-webhook-delivery-job";

/**
 * Where a survey invite shows up on its response outside the invites API (ADR 0079, spec 5.2), against
 * real Postgres: `Response.inviteId` is omitted from every read by default, so only the real client shows
 * which reads select it. API v3 returns it on the read of one response and filters the list by it, and
 * the webhook body carries it, `null` without an invite. In the app it is one more built-in value, read
 * and filtered from one catalog entry, and a Response completed run reads it. API v1 and v2 are pinned by
 * `management-response-payload.integration.test.ts`.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
// The webhook delivery job is enqueued, not sent: the body is built from what was enqueued.
vi.mock("@formbricks/jobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@formbricks/jobs")>()),
  enqueueWebhookDeliveryJob: vi.fn(async () => ({ jobId: "job", jobName: "webhook-delivery.process" })),
}));
vi.mock("@/lib/upgrade/compatibility", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/upgrade/compatibility")>()),
  isNewReleaseWorkEnabled: vi.fn(async () => true),
}));

let owner: TApiOwner;
let apiKey: string;
let surveyId: string;

const makeInvite = async () =>
  prisma.surveyInvite.create({
    data: {
      surveyId,
      workspaceId: owner.workspaceId,
      tokenHash: `hash-${crypto.randomUUID()}`,
      tokenEncrypted: "encrypted",
      source: "api",
    },
    select: { id: true },
  });

const makeResponse = async (inviteId: string | null) =>
  (
    await prisma.response.create({
      data: { surveyId, inviteId, finished: true, data: {} },
      select: { id: true },
    })
  ).id;

const read = (responseId: string) =>
  callRoute(readV3Response, {
    path: `/api/v3/responses/${responseId}`,
    params: { responseId },
    apiKey,
  });

const list = (query: Record<string, string>) =>
  callRoute(listV3Responses, {
    path: "/api/v3/responses",
    query: { workspaceId: owner.workspaceId, ...query },
    apiKey,
  });

beforeEach(async () => {
  vi.mocked(enqueueWebhookDeliveryJob).mockClear();
  await resetDb();
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
  surveyId = (
    await prisma.survey.create({
      data: {
        name: "Delivery feedback",
        type: "link",
        status: "inProgress",
        workspaceId: owner.workspaceId,
        visibility: "workspace",
      },
      select: { id: true },
    })
  ).id;
  await synchronizeAuthzedIntegrationFixture();
});

describe("API v3 responses", () => {
  test("the read of one response carries its invite's ID, null without one", async () => {
    const invite = await makeInvite();
    const fromInvite = await makeResponse(invite.id);
    const plain = await makeResponse(null);

    const [withInvite, without] = [await read(fromInvite), await read(plain)];

    expect(withInvite.status).toBe(200);
    expect(withInvite.body.data.inviteId).toBe(invite.id);
    expect(without.body.data).toHaveProperty("inviteId", null);
  });

  test("the list filters by inviteId, and its rows don't carry the field", async () => {
    const invite = await makeInvite();
    const fromInvite = await makeResponse(invite.id);
    await makeResponse(null);
    await makeResponse((await makeInvite()).id);

    const filtered = await list({ surveyId, inviteId: invite.id });

    expect(filtered.status).toBe(200);
    expect((filtered.body.data as { id: string }[]).map((row) => row.id)).toEqual([fromInvite]);
    expect(filtered.body.data[0]).not.toHaveProperty("inviteId");
    expect(
      (filtered.body.data[0].embeddedData as { name: string }[]).map((entry) => entry.name)
    ).not.toContain("inviteId");
  });

  test("an inviteId that is no ID is refused", async () => {
    const refused = await list({ inviteId: "not an id" });

    expect(refused.status).toBe(400);
  });
});

describe("in the app and in Workflows", () => {
  test("the responses page reads each response's invite and filters by whether it has one", async () => {
    const invite = await makeInvite();
    const fromInvite = await makeResponse(invite.id);
    await makeResponse(null);

    const withInvite = await getResponses(
      surveyId,
      10,
      0,
      { reserved: { inviteId: { op: "isSet" } } },
      undefined,
      { withInviteId: true }
    );
    const without = await getResponses(surveyId, 10, 0, { reserved: { inviteId: { op: "isNotSet" } } });

    expect(withInvite.map(({ id, inviteId }) => ({ id, inviteId }))).toEqual([
      { id: fromInvite, inviteId: invite.id },
    ]);
    expect(without).toHaveLength(1);
    expect(without[0].id).not.toBe(fromInvite);
  });

  test("a run reads the invite as response.inviteId, and v1's read still leaves it out", async () => {
    const invite = await makeInvite();
    const responseId = await makeResponse(invite.id);
    const survey = await getSurvey(surveyId);
    if (!survey) throw new Error("survey not found");

    const forRun = await getResponse(responseId, { withInviteId: true });
    const forV1 = await getResponse(responseId);
    if (!forRun) throw new Error("response not found");
    const runData = buildWorkflowResponseRunData({
      survey,
      response: forRun,
      workspaceId: owner.workspaceId,
      webappUrl: "https://app.example.com",
      isContactsEnabled: false,
    });

    expect(runData.data.inviteId).toBe(invite.id);
    expect(forV1).not.toHaveProperty("inviteId");
  });
});

describe("the webhook body", () => {
  const runPipeline = async (responseId: string) => {
    await prisma.webhook.create({
      data: {
        name: "CRM",
        url: "https://hooks.example.com/in",
        source: "user",
        workspaceId: owner.workspaceId,
        triggers: ["responseUpdated"],
        surveyIds: [],
      },
    });
    const response = await getResponseSnapshotForPipeline(responseId);
    if (!response) throw new Error("response not found");
    await processResponsePipelineJob(
      { event: "responseUpdated", response, workspaceId: owner.workspaceId, surveyId },
      {
        attempt: 1,
        maxAttempts: 3,
        jobId: "pipeline-job",
        jobName: "response-pipeline.process",
        queueName: "q",
      }
    );
    const [payload] = vi.mocked(enqueueWebhookDeliveryJob).mock.calls[0];
    return JSON.parse(buildWebhookDeliveryBody(payload)) as { data: { inviteId?: string | null } };
  };

  test("carries the invite the response came from", async () => {
    const invite = await makeInvite();
    const responseId = await makeResponse(invite.id);

    const body = await runPipeline(responseId);

    expect(body.data.inviteId).toBe(invite.id);
  });

  test("carries null for a response without an invite", async () => {
    const responseId = await makeResponse(null);

    const body = await runPipeline(responseId);

    expect(body.data).toHaveProperty("inviteId", null);
  });
});
