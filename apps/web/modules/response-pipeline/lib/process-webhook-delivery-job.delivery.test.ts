import {
  data,
  mockFindFirst,
  mockLoggerError,
  mockLoggerInfo,
  mockLoggerWarn,
  mockSurveyFindUnique,
  mockVisibilityReady,
} from "./__mocks__/process-webhook-delivery-job-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { JobExecutionContext } from "@formbricks/jobs";
import { InvalidInputError } from "@formbricks/types/errors";
import { WebhookDnsResolutionError } from "@/lib/utils/validate-webhook-url";
import {
  WebhookDeliveryTimeoutError,
  sendSignedWebhookRequest,
} from "@/modules/integrations/webhooks/lib/send-signed-webhook";
import { buildWebhookDeliveryBody, processWebhookDeliveryJob } from "./process-webhook-delivery-job";
import { recordWebhookDeliveryOutcome } from "./webhook-delivery-metrics";

const mockSend = vi.mocked(sendSignedWebhookRequest);
const mockRecordOutcome = vi.mocked(recordWebhookDeliveryOutcome);

const target = {
  url: "https://hooks.example.com/in/abc?token=capability-token",
  secret: "whsec_test",
  triggers: ["responseFinished", "responseCreated"],
  surveyIds: [] as string[],
};

const createContext = (overrides: Partial<JobExecutionContext> = {}): JobExecutionContext => ({
  attempt: 1,
  jobId: "whd-parent-1-webhook_123",
  jobName: "webhook-delivery.process",
  maxAttempts: 5,
  queueName: "background-jobs",
  ...overrides,
});

const allLogCalls = () =>
  JSON.stringify([...mockLoggerInfo.mock.calls, ...mockLoggerWarn.mock.calls, ...mockLoggerError.mock.calls]);

describe("processWebhookDeliveryJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSurveyFindUnique.mockResolvedValue({
      visibility: "workspace",
      visibilityVersion: 0,
      visibilityProjectedVersion: 0,
    });
    mockFindFirst.mockResolvedValue({ ...target, surveyIds: [] });
  });

  test("re-reads url and secret, delivers with the fan-out webhook-id, and records the outcome", async () => {
    mockSend.mockResolvedValue({ statusCode: 200 });

    await expect(processWebhookDeliveryJob(data, createContext())).resolves.toBeUndefined();

    // Scoped in the query: a foreign workspace cannot return this webhook's URL or secret at all.
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { id: "webhook_123", workspaceId: "workspace_123" },
      select: { url: true, secret: true, triggers: true, surveyIds: true },
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith({
      url: target.url,
      secret: "whsec_test",
      body: buildWebhookDeliveryBody(data),
      messageId: "b".repeat(64),
    });
    expect(mockRecordOutcome).toHaveBeenCalledWith({
      outcome: "delivered",
      event: "responseFinished",
      statusCode: 200,
      durationMs: expect.any(Number),
    });
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "delivered",
        statusCode: 200,
        webhookId: "webhook_123",
        responseId: "response_123",
        webhookUrlHost: "hooks.example.com",
        attempt: 1,
        maxAttempts: 5,
      }),
      "Webhook delivered"
    );
  });

  test("uses the same webhook-id on every attempt of the job", async () => {
    mockSend.mockResolvedValue({ statusCode: 200 });

    await processWebhookDeliveryJob(data, createContext({ attempt: 1 }));
    await processWebhookDeliveryJob(data, createContext({ attempt: 3 }));

    const messageIds = mockSend.mock.calls.map(([input]) => input.messageId);
    expect(messageIds).toEqual(["b".repeat(64), "b".repeat(64)]);
  });

  test("sends unsigned when the webhook has no secret", async () => {
    mockFindFirst.mockResolvedValue({ ...target, secret: null });
    mockSend.mockResolvedValue({ statusCode: 200 });

    await processWebhookDeliveryJob(data, createContext());

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ secret: null }));
  });

  test.each([500, 502, 503, 429, 408, 302])(
    "status %s fails the attempt with a retryable error and a warning while attempts remain",
    async (statusCode) => {
      mockSend.mockResolvedValue({ statusCode });

      const promise = processWebhookDeliveryJob(data, createContext({ attempt: 2 }));

      await expect(promise).rejects.toThrow(`status ${statusCode}`);
      await expect(promise).rejects.not.toMatchObject({ name: "UnrecoverableError" });
      expect(mockRecordOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "retryable_failure", statusCode })
      );
      expect(mockLoggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "retryable_failure", statusCode, attempt: 2, maxAttempts: 5 }),
        "Webhook delivery failed; retry scheduled"
      );
      expect(mockLoggerError).not.toHaveBeenCalled();
    }
  );

  test("logs at error level when the last attempt fails retryably", async () => {
    mockSend.mockResolvedValue({ statusCode: 503 });

    await expect(processWebhookDeliveryJob(data, createContext({ attempt: 5 }))).rejects.toThrow(
      "status 503"
    );

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "retryable_failure", attempt: 5, maxAttempts: 5 }),
      "Webhook delivery failed; retries exhausted"
    );
    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  test.each([400, 401, 403, 404, 410, 422])(
    "status %s is a permanent failure that BullMQ must not retry",
    async (statusCode) => {
      mockSend.mockResolvedValue({ statusCode });

      await expect(processWebhookDeliveryJob(data, createContext())).rejects.toMatchObject({
        name: "UnrecoverableError",
        message: expect.stringContaining(`status ${statusCode}`),
      });

      expect(mockRecordOutcome).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "permanent_failure", statusCode })
      );
      expect(mockLoggerError).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "permanent_failure", statusCode }),
        "Webhook delivery failed permanently"
      );
    }
  );

  test("an SSRF policy rejection is permanent", async () => {
    mockSend.mockRejectedValue(
      new InvalidInputError("Webhook URL must not point to private or internal IP addresses")
    );

    await expect(processWebhookDeliveryJob(data, createContext())).rejects.toMatchObject({
      name: "UnrecoverableError",
      message: expect.stringContaining("private or internal IP addresses"),
    });
    expect(mockRecordOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "permanent_failure", statusCode: undefined })
    );
  });

  test("a DNS resolution failure is retried, even though it is an InvalidInputError", async () => {
    mockSend.mockRejectedValue(new WebhookDnsResolutionError("Could not resolve webhook URL hostname: x"));

    const promise = processWebhookDeliveryJob(data, createContext());

    await expect(promise).rejects.toThrow("Could not resolve webhook URL hostname");
    expect(allLogCalls()).not.toContain("Could not resolve webhook URL hostname");
    await expect(promise).rejects.not.toMatchObject({ name: "UnrecoverableError" });
    expect(mockRecordOutcome).toHaveBeenCalledWith(expect.objectContaining({ outcome: "retryable_failure" }));
  });

  test.each([
    ["a timeout", new WebhookDeliveryTimeoutError(5000)],
    ["a network error", new TypeError("fetch failed")],
    ["a non-Error rejection", "socket hang up"],
  ])("%s is retried", async (_label, error) => {
    mockSend.mockRejectedValue(error);

    const promise = processWebhookDeliveryJob(data, createContext());

    await expect(promise).rejects.toThrow("delivery failed");
    await expect(promise).rejects.not.toMatchObject({ name: "UnrecoverableError" });
    expect(mockRecordOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "retryable_failure", durationMs: expect.any(Number) })
    );
  });

  test("completes without a request when the webhook was deleted", async () => {
    mockFindFirst.mockResolvedValue(null);

    await expect(processWebhookDeliveryJob(data, createContext())).resolves.toBeUndefined();

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: "skipped_deleted", event: "responseFinished" });
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "skipped_deleted", webhookId: "webhook_123" }),
      "Webhook delivery skipped: webhook deleted"
    );
  });

  test.each([
    ["the event was unsubscribed", { triggers: ["responseCreated"] }],
    ["the webhook was re-scoped to other surveys", { surveyIds: ["survey_999"] }],
  ])("completes without a request when %s", async (_label, overrides) => {
    mockFindFirst.mockResolvedValue({ ...target, ...overrides });

    await expect(processWebhookDeliveryJob(data, createContext())).resolves.toBeUndefined();

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRecordOutcome).toHaveBeenCalledWith({
      outcome: "skipped_rescoped",
      event: "responseFinished",
    });
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "skipped_rescoped" }),
      "Webhook delivery skipped: webhook no longer subscribed to this event"
    );
  });

  test("completes without a request when the survey was restricted after fan-out", async () => {
    mockFindFirst.mockResolvedValue(target);
    mockVisibilityReady.mockResolvedValueOnce(true);
    mockSurveyFindUnique.mockResolvedValue({
      visibility: "restricted",
      visibilityProjectedVersion: 1,
      visibilityVersion: 1,
    });

    await expect(processWebhookDeliveryJob(data, createContext())).resolves.toBeUndefined();

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRecordOutcome).toHaveBeenCalledWith({
      outcome: "skipped_not_visible",
      event: "responseFinished",
    });
  });

  test("completes without a request when the survey was deleted while the delivery was queued", async () => {
    mockFindFirst.mockResolvedValue(target);
    mockVisibilityReady.mockResolvedValueOnce(true);
    mockSurveyFindUnique.mockResolvedValue(null);

    await expect(processWebhookDeliveryJob(data, createContext())).resolves.toBeUndefined();

    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRecordOutcome).toHaveBeenCalledWith({
      outcome: "skipped_not_visible",
      event: "responseFinished",
    });
  });

  test("treats a webhook that the workspace-scoped read cannot see as gone", async () => {
    // The scoped `where` returns nothing for another workspace's id, so this lands on the deleted path
    // rather than reaching a subscription check with a foreign row in hand.
    mockFindFirst.mockResolvedValue(null);

    await expect(
      processWebhookDeliveryJob({ ...data, workspaceId: "workspace_other" }, createContext())
    ).resolves.toBeUndefined();

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "webhook_123", workspaceId: "workspace_other" } })
    );
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: "skipped_deleted", event: "responseFinished" });
  });

  test("still delivers when the webhook is scoped to a survey list that includes this survey", async () => {
    mockFindFirst.mockResolvedValue({ ...target, surveyIds: ["survey_999", "survey_123"] });
    mockSend.mockResolvedValue({ statusCode: 200 });

    await expect(processWebhookDeliveryJob(data, createContext())).resolves.toBeUndefined();

    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  test("rethrows database pool exhaustion so BullMQ retries, with a warning", async () => {
    const poolError = new Error("Timed out fetching a new connection from the connection pool");
    mockFindFirst.mockRejectedValue(poolError);

    await expect(processWebhookDeliveryJob(data, createContext())).rejects.toBe(poolError);

    expect(mockSend).not.toHaveBeenCalled();
    // Counted, so a delivery-failure alert cannot stay green through a database outage.
    expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: "load_failed", event: "responseFinished" });
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        err: { errName: "Error", errStack: expect.any(String) },
        webhookId: "webhook_123",
      }),
      "Webhook delivery hit database pool exhaustion and will be retried"
    );
  });

  test("announces the loss when the last attempt fails to read the webhook", async () => {
    // A load failure on attempt 5 drops the event exactly like an exhausted HTTP retry, so it has to
    // emit the message the Job Runner troubleshooting table tells operators to grep for.
    const poolError = new Error("Timed out fetching a new connection from the connection pool");
    mockFindFirst.mockRejectedValue(poolError);

    await expect(processWebhookDeliveryJob(data, createContext({ attempt: 5 }))).rejects.toBe(poolError);

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "load_failed", attempt: 5, maxAttempts: 5 }),
      "Webhook delivery failed; retries exhausted"
    );
    // and must not still promise a retry it will not get
    const logged = JSON.stringify([...mockLoggerWarn.mock.calls, ...mockLoggerError.mock.calls]);
    expect(logged).not.toContain("will be retried");
  });

  test("rethrows other database errors so BullMQ retries", async () => {
    const dbError = new Error("connection refused");
    mockFindFirst.mockRejectedValue(dbError);

    await expect(processWebhookDeliveryJob(data, createContext())).rejects.toBe(dbError);

    expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: "load_failed", event: "responseFinished" });
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        err: { errName: "Error", errStack: expect.any(String) },
        outcome: "load_failed",
      }),
      "Webhook delivery could not load the webhook and will be retried"
    );
  });

  test("never logs the response payload, the secret, or the URL's capability token", async () => {
    mockSend.mockResolvedValue({ statusCode: 500 });

    await expect(processWebhookDeliveryJob(data, createContext({ attempt: 5 }))).rejects.toThrow(
      "status 500"
    );
    mockSend.mockResolvedValue({ statusCode: 200 });
    await processWebhookDeliveryJob(data, createContext());

    const logged = allLogCalls();
    expect(logged).not.toContain("sensitive answer");
    expect(logged).not.toContain("whsec_test");
    expect(logged).not.toContain("capability-token");
    expect(logged).toContain("hooks.example.com");
  });
});

describe("buildWebhookDeliveryBody calBookingsByQuestionId", () => {
  const booking = { status: "booked", startTime: "2026-11-05T10:00:00.000Z", title: "Intro call" } as const;

  test("adds what the Cal.com element reported beside the unchanged data", () => {
    const body = JSON.parse(buildWebhookDeliveryBody({ ...data, calBookings: { cal1: booking } }));

    expect(body.data.calBookingsByQuestionId).toEqual({ cal1: booking });
  });

  test("leaves the key out when the response holds no booking, so every other body is unchanged", () => {
    const body = JSON.parse(buildWebhookDeliveryBody(data));

    expect(body.data).not.toHaveProperty("calBookingsByQuestionId");
  });
});

// ADR 0079: the only fact about a survey invite that travels with its response.
describe("buildWebhookDeliveryBody inviteId", () => {
  test("carries the invite the response came from", () => {
    const body = JSON.parse(buildWebhookDeliveryBody({ ...data, inviteId: "cmb1wz7pd000ajl08xyz12345" }));

    expect(body.data.inviteId).toBe("cmb1wz7pd000ajl08xyz12345");
  });

  test.each([null, undefined])(
    "is null without an invite, also for a job queued before the key (%s)",
    (inviteId) => {
      const body = JSON.parse(buildWebhookDeliveryBody({ ...data, inviteId }));

      expect(Object.keys(body.data)).toContain("inviteId");
      expect(body.data.inviteId).toBeNull();
    }
  );
});
