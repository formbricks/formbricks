import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  type JobHandlerOverrides,
  type JobsRuntimeHandle,
  ONE_SHOT_JOB_NAMES,
  type TWorkflowHttpRequestDeliveryJobData,
  startJobsRuntime,
} from "@formbricks/jobs";
import { getSurveyLinkId, seedDistribution } from "@/integration/distribution-fixture";
import { resetDb } from "@/integration/reset-db";
import { hashSha256 } from "@/lib/crypto";
import { toJobHandlerOverride } from "@/lib/jobs/handler-override";
import { createWorkflowInvite } from "../create-invite/invite-effects";
import type { WorkflowHttpCall, WorkflowHttpCallResult } from "../http-request/send-http-request";
import { createWorkflowHttpRequestDeliveryJobHandler } from "./deliver-http-request-job";
import type { WorkflowRunEffects } from "./effects";
import { createWorkflowRunJobHandler } from "./process-workflow-run-job";
import { executeWorkflowTestRun } from "./run-test";

/**
 * A run with a Create invite step on a real jobs runtime, Redis queue and Postgres (spec 5.3, Testing
 * Decisions seam 2): the step makes the invite through the invites module, a later HTTP request sends its
 * link, no stored row of the run holds the link (ADR 0081), a "Don't wait" request gets its link back
 * before it is sent, and a deleted invite fails what uses its link for good.
 */

const INVITE_PATH = /\/i\/([0-9A-Za-z]{22})/;

const definition = {
  schemaVersion: 1,
  entryNodeId: "trigger",
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: [
    {
      id: "invite",
      type: "action",
      actionType: "create_invite",
      config: {
        surveyId: "",
        embeddedData: [{ field: "agent", value: "#recall:payload.agent/fallback:#" }],
        contact: null,
        onContactNotFound: "reject",
        externalReference: "#recall:payload.ticket/fallback:#",
        expiry: { type: "afterDays", days: 14 },
        linkParameters: [{ key: "lang", value: "#recall:payload.language/fallback:#" }],
      },
    },
    {
      id: "notify",
      type: "action",
      actionType: "http_request",
      config: {
        method: "POST",
        url: "https://crm.example.com/notes",
        queryParameters: [{ name: "link", value: "#recall:steps.invite.surveyInviteLink/fallback:#" }],
        headers: [],
        body: JSON.stringify({
          invite: "#recall:steps.invite.surveyInviteId/fallback:#",
          link: "#recall:steps.invite.surveyInviteLink/fallback:#",
          created: "#recall:steps.invite.isNewInvite/fallback:#",
        }),
        responseMode: "wait",
        continueOnError: false,
      },
    },
    {
      id: "later",
      type: "action",
      actionType: "http_request",
      config: {
        method: "POST",
        url: "https://sms.example.com/send",
        queryParameters: [],
        headers: [{ name: "X-Invite", value: "#recall:steps.invite.surveyInviteLink/fallback:#" }],
        body: JSON.stringify({ text: "Tell us: #recall:steps.invite.surveyInviteLink/fallback:#" }),
        responseMode: "dont_wait",
        continueOnError: false,
      },
    },
  ],
  edges: [
    { id: "e1", source: "trigger", target: "invite" },
    { id: "e2", source: "invite", target: "notify" },
    { id: "e3", source: "notify", target: "later" },
  ],
};

const waitFor = async (condition: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("condition_not_met");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

/** The target echoes what it got, so its response holds the link too. */
const echo = (call: WorkflowHttpCall): WorkflowHttpCallResult => ({
  response: {
    status: 200,
    contentType: "application/json",
    bodyText: JSON.stringify({ received: call.url, body: call.body ?? null }),
    truncated: false,
  },
  error: null,
  attempts: 1,
});

describe("a run with a Create invite step (real worker, queue and database)", () => {
  const prefix = `{formbricks:jobs:create-invite-it:${randomUUID()}}`;
  let runtime: JobsRuntimeHandle | null = null;
  let workspaceId: string;
  let workflowId: string;
  let surveyId: string;

  const sent: WorkflowHttpCall[] = [];
  let beforeDelivery: (data: TWorkflowHttpRequestDeliveryJobData) => Promise<void> = () => Promise.resolve();

  const effects: WorkflowRunEffects = {
    sendEmail: vi.fn(() => Promise.resolve(true)),
    sendHttpRequest: (call) => {
      sent.push(call);
      return Promise.resolve(echo(call));
    },
    enqueueHttpRequestDelivery: async (data) => {
      await beforeDelivery(data);
      await runtime?.queues["workflow-runs"].add(ONE_SHOT_JOB_NAMES.workflowHttpRequestDelivery, data, {
        jobId: `${data.workflowRunId}-${data.stepId}`,
        attempts: 1,
      });
    },
    createSurveyInvite: createWorkflowInvite,
  };

  const start = async () => {
    const runHandler = createWorkflowRunJobHandler(effects, {
      organizationConcurrency: 5,
      timeLimitMs: 300_000,
      now: () => new Date(),
    });
    const deliveryHandler = createWorkflowHttpRequestDeliveryJobHandler({
      send: (call) => {
        sent.push(call);
        return Promise.resolve(echo(call));
      },
      organizationConcurrency: () => 5,
    });
    const overrides: JobHandlerOverrides = {
      // Through the adapter the app registers its handlers with, as the app does.
      [ONE_SHOT_JOB_NAMES.workflowRun]: toJobHandlerOverride(runHandler),
      [ONE_SHOT_JOB_NAMES.workflowHttpRequestDelivery]: toJobHandlerOverride(deliveryHandler),
    };
    runtime = await startJobsRuntime({
      redisUrl: process.env.REDIS_URL ?? "",
      prefix,
      manageSignals: false,
      jobHandlerOverrides: overrides,
    });
    return runtime;
  };

  const addRun = async (payload: Record<string, unknown>, status: "queued" | "running" = "queued") =>
    (
      await prisma.workflowRun.create({
        data: {
          workflowId,
          workspaceId,
          status,
          triggerType: "webhook",
          triggerPayload: {
            type: "webhook",
            workspaceId,
            payload,
            triggeredAt: new Date().toISOString(),
          } as never,
          startedAt: status === "running" ? new Date() : null,
        },
      })
    ).id;

  const enqueueRun = (runId: string) =>
    runtime?.queues["workflow-runs"].add(
      ONE_SHOT_JOB_NAMES.workflowRun,
      { workflowRunId: runId, workflowId, workspaceId },
      { jobId: runId, attempts: 3 }
    );

  const readRun = (id: string) =>
    prisma.workflowRun.findUniqueOrThrow({
      where: { id },
      include: { logs: { orderBy: { sequence: "asc" } } },
    });

  const isFinished = async (runId: string) => {
    const run = await readRun(runId);
    const later = run.logs.find((log) => log.stepId === "later");
    return run.status !== "running" && run.status !== "queued" && (!later || later.status !== "running");
  };

  const payload = { ticket: "T-81", agent: "J. Okafor", language: "de" };

  beforeEach(async () => {
    await resetDb();
    sent.length = 0;
    beforeDelivery = () => Promise.resolve();
    const organization = await prisma.organization.create({ data: { name: "ACME Inc." } });
    workspaceId = (
      await prisma.workspace.create({ data: { name: "Retail Banking", organizationId: organization.id } })
    ).id;
    surveyId = (
      await prisma.survey.create({
        data: {
          name: "Branch visit feedback",
          type: "link",
          status: "inProgress",
          workspaceId,
          visibility: "workspace",
        },
        select: { id: true },
      })
    ).id;
    const field = await prisma.embeddedData.create({
      data: { name: "agent", source: "ingested", dataType: "string", locked: false, surveyId, workspaceId },
      select: { id: true },
    });
    await prisma.surveyEmbeddedData.create({
      data: { workspaceId, surveyId, embeddedDataId: field.id, storageKey: "agent", order: 0 },
    });
    const withSurvey = structuredClone(definition);
    withSurvey.nodes[0].config.surveyId = surveyId;
    workflowId = (
      await prisma.workflow.create({
        data: { name: "Ask after a visit", workspaceId, definition: withSurvey as never },
      })
    ).id;
    await start();
  });

  afterEach(async () => {
    const active = runtime;
    runtime = null;
    if (!active) return;
    await waitFor(async () => (await active.queues["workflow-runs"].getActiveCount()) === 0).catch(
      () => undefined
    );
    await active.queues["workflow-runs"].obliterate({ force: true }).catch(() => undefined);
    await active.queue.obliterate({ force: true }).catch(() => undefined);
    await active.close();
  });

  test("makes the invite, sends its working link with the parameters, and no stored row of the run holds it", async () => {
    const runId = await addRun(payload);
    await enqueueRun(runId);
    await waitFor(() => isFinished(runId));

    const invites = await prisma.surveyInvite.findMany({ where: { surveyId } });
    expect(invites).toHaveLength(1);
    const [invite] = invites;
    expect(invite).toMatchObject({
      source: "workflow",
      workflowId,
      externalReference: "T-81",
      embeddedData: { agent: "J. Okafor" },
    });

    // The waiting request got the real link, with `?lang=de`, in its query and its body.
    const notify = sent.find((call) => new URL(call.url).host === "crm.example.com");
    const body = JSON.parse(notify?.body ?? "{}") as { invite: string; link: string; created: boolean };
    const token = INVITE_PATH.exec(body.link)?.[1] ?? "";
    expect(hashSha256(token)).toBe(
      (await prisma.surveyInvite.findUniqueOrThrow({ where: { id: invite.id } })).tokenHash
    );
    expect(body).toEqual({
      invite: invite.id,
      link: expect.stringMatching(/\/i\/[0-9A-Za-z]{22}\?lang=de$/),
      created: true,
    });
    expect(notify?.url).toContain(encodeURIComponent(body.link));

    // The "Don't wait" request got its link back before it was sent.
    const later = sent.find((call) => call.url === "https://sms.example.com/send");
    expect(later?.headers["X-Invite"]).toBe(body.link);
    expect(later?.body).toContain(body.link);

    const run = await readRun(runId);
    expect(run.status).toBe("completed");
    expect(run.logs.map((log) => [log.stepId, log.status])).toEqual([
      ["invite", "succeeded"],
      ["notify", "succeeded"],
      ["later", "succeeded"],
    ]);
    // Nowhere: not the step's output, not the saved requests, not the echoing responses, not run data.
    const stored = JSON.stringify({ data: run.data, error: run.error, logs: run.logs });
    expect(stored).not.toContain(token);
    expect(run.logs[0].output).toMatchObject({
      inviteId: invite.id,
      created: true,
      link: expect.stringContaining("/i/••••••?lang=de"),
    });
    expect(JSON.stringify(run.logs[1].output)).toContain("/i/••••••");
    expect(run.logs[2].output).toMatchObject({ delivery: "sent" });
  }, 30_000);

  test("a step saved before Links makes its invite on the Survey link; a picked Link gets it, unless archived", async () => {
    const legacy = await addRun(payload);
    await enqueueRun(legacy);
    await waitFor(() => isFinished(legacy));
    const [onSurveyLink] = await prisma.surveyInvite.findMany({ where: { surveyId } });
    expect(onSurveyLink.distributionId).toBe(await getSurveyLinkId(surveyId));

    const paused = await seedDistribution({ surveyId, workspaceId }, { status: "paused" });
    const withLink = structuredClone(definition);
    Object.assign(withLink.nodes[0].config, { surveyId, distributionId: paused });
    await prisma.workflow.update({ where: { id: workflowId }, data: { definition: withLink as never } });
    const picked = await addRun({ ...payload, ticket: "T-82" });
    await enqueueRun(picked);
    await waitFor(() => isFinished(picked));
    const onPicked = await prisma.surveyInvite.findFirstOrThrow({ where: { externalReference: "T-82" } });
    expect(onPicked.distributionId).toBe(paused);

    await prisma.distribution.update({ where: { id: paused }, data: { status: "archived" } });
    const refused = await addRun({ ...payload, ticket: "T-83" });
    await enqueueRun(refused);
    await waitFor(() => isFinished(refused));
    const run = await readRun(refused);
    expect(run.status).toBe("failed");
    expect(run.logs[0].error).toMatch(/Link is archived/);
    expect(await prisma.surveyInvite.count({ where: { externalReference: "T-83" } })).toBe(0);
  }, 30_000);

  test("a second run with the same external reference gets the same invite with created false", async () => {
    const first = await addRun(payload);
    await enqueueRun(first);
    await waitFor(() => isFinished(first));
    const second = await addRun(payload);
    await enqueueRun(second);
    await waitFor(() => isFinished(second));

    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(1);
    const run = await readRun(second);
    expect(run.logs[0].output).toMatchObject({ created: false });
    const createdFlags = sent
      .filter((call) => new URL(call.url).host === "crm.example.com")
      .map((call) => {
        const body: unknown = JSON.parse(call.body ?? "{}");
        if (!body || typeof body !== "object" || !("created" in body))
          throw new Error("Missing created flag");
        return body.created;
      });
    expect(createdFlags).toEqual([true, false]);
  }, 30_000);

  test("a Don't wait request whose invite is gone by the time it is sent fails for good, unsent", async () => {
    beforeDelivery = async () => {
      await prisma.surveyInvite.deleteMany({ where: { surveyId } });
    };
    const runId = await addRun(payload);
    await enqueueRun(runId);
    await waitFor(() => isFinished(runId));

    const later = (await readRun(runId)).logs.find((log) => log.stepId === "later");
    expect(later?.status).toBe("failed");
    expect(later?.error).toMatch(/no longer exists/);
    expect(sent.some((call) => call.url === "https://sms.example.com/send")).toBe(false);
  }, 30_000);

  test("a Test run makes no invite and hands later steps the placeholder link", async () => {
    const runId = (
      await prisma.workflowRun.create({
        data: {
          workflowId,
          workspaceId,
          status: "queued",
          isDryRun: true,
          triggerType: "webhook",
          triggerPayload: {
            type: "webhook",
            workspaceId,
            payload,
            triggeredAt: new Date().toISOString(),
          } as never,
        },
      })
    ).id;

    await executeWorkflowTestRun({ runId, workflowId, workspaceId });

    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
    const run = await readRun(runId);
    expect(run.status).toBe("completed");
    expect(run.logs[0].output).toMatchObject({
      inviteId: null,
      created: true,
      link: expect.stringMatching(/\/i\/TEST-RUN\?lang=de$/),
    });
    // "Don't wait" hands nothing to a job in a Test run; its request shows the placeholder.
    expect(JSON.stringify(run.logs[2].output)).toContain("/i/TEST-RUN?lang=de");
  }, 30_000);

  test("a retried job that continues after the invite was deleted fails the first step that uses its link, for good", async () => {
    // The job died after the invite step finished: its row holds the masked link of an invite that is gone.
    const runId = await addRun(payload, "running");
    await prisma.workflowRunLog.create({
      data: {
        runId,
        sequence: 1,
        stepId: "invite",
        stepType: "create_invite",
        status: "succeeded",
        input: { surveyId },
        output: {
          surveyId,
          inviteId: "cm9zr4mps000908l8gonegone",
          created: true,
          link: "https://x/i/••••••?lang=de",
        },
        startedAt: new Date(),
        finishedAt: new Date(),
      },
    });
    await enqueueRun(runId);
    await waitFor(() => isFinished(runId));

    const run = await readRun(runId);
    expect(run.status).toBe("failed");
    expect(run.logs.find((log) => log.stepId === "notify")?.status).toBe("failed");
    expect(run.logs.find((log) => log.stepId === "notify")?.error).toMatch(/no longer exists/);
    expect(sent).toHaveLength(0);
  }, 30_000);
});
