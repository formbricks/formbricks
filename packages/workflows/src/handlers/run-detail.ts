import { z } from "zod";
import {
  type TWorkflowRunStep,
  type TWorkflowRunStepDetail,
  ZWorkflowRunHttpDelivery,
  ZWorkflowRunHttpRequestRecord,
  ZWorkflowRunHttpResponseRecord,
} from "../contracts/run-detail";
import type { WorkflowRunLogRow } from "../services/ports";
import { ZWorkflowHttpResponseMode } from "../types/actions/http-request";
import { ZWorkflowIfElseBranch } from "../types/document";
import type { TWorkflowRunData } from "../types/runs";

/**
 * Builds run detail per step (ENG-7181) from a run's log rows and the steps its If/else and Switch steps did
 * not take. Log `input`/`output` are free-form JSON written by the runner (and, for older runs, by
 * older runners), so every field is read with a tolerant parse: a shape this code doesn't know comes
 * back as null rather than failing the whole run read.
 */

const readAs = <T>(schema: z.ZodType<T>, value: unknown): T | null => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const ZString = z.string();
const ZConditionResults = z.array(z.object({ id: z.string(), matched: z.boolean() }));
const ZAttempts = z.number().int().nonnegative();
const ZTestSample = z.enum(["used", "missing"]);
const ZBrandKitRef = z.object({ id: z.string(), name: z.string() });

const describeIfElse = (output: Record<string, unknown>): TWorkflowRunStepDetail => ({
  kind: "if_else",
  branch: readAs(ZWorkflowIfElseBranch, output.branch),
  conditions: (readAs(ZConditionResults, output.conditions) ?? []).map(({ id, matched }) => ({
    id,
    matched,
  })),
});

const describeFilter = (output: Record<string, unknown>): TWorkflowRunStepDetail => ({
  kind: "filter",
  passed: readAs(z.boolean(), output.passed),
  conditions: (readAs(ZConditionResults, output.conditions) ?? []).map(({ id, matched }) => ({
    id,
    matched,
  })),
});

const describeSwitch = (output: Record<string, unknown>): TWorkflowRunStepDetail => ({
  kind: "switch",
  branch: readAs(ZString, output.branch),
  cases: (readAs(ZConditionResults, output.cases) ?? []).map(({ id, matched }) => ({ id, matched })),
});

/** The kit a Send email step was sent in, as named then: only its id and name, whatever else the log holds. */
const pickBrandKit = (value: unknown) => {
  const brandKit = readAs(ZBrandKitRef, value);
  return brandKit ? { id: brandKit.id, name: brandKit.name } : null;
};

const describeSendEmail = (
  input: Record<string, unknown>,
  output: Record<string, unknown>
): TWorkflowRunStepDetail => ({
  kind: "send_email",
  recipient: readAs(ZString, output.recipient),
  subject: readAs(ZString, input.subject),
  // Kept at send time since ENG-7915; an older run has none.
  brandKit: pickBrandKit(output.brandKit),
});

const pickRequest = (value: unknown) => {
  const request = readAs(ZWorkflowRunHttpRequestRecord.loose(), value);
  if (!request) return null;
  return {
    method: request.method,
    url: request.url,
    headers: request.headers.map(({ name, value: headerValue }) => ({ name, value: headerValue })),
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(request.bodyTruncated ? { bodyTruncated: true } : {}),
  };
};

/** The response fields sit beside `request` on the log output (`status`, `contentType`, `body`). */
const pickResponse = (output: Record<string, unknown>) => {
  const response = readAs(ZWorkflowRunHttpResponseRecord.loose(), {
    status: output.status,
    contentType: output.contentType ?? null,
    body: output.body,
    bodyTruncated: output.bodyTruncated,
  });
  if (!response) return null;
  return {
    status: response.status,
    contentType: response.contentType,
    body: response.body,
    ...(response.bodyTruncated ? { bodyTruncated: true } : {}),
  };
};

const describeHttpRequest = (output: Record<string, unknown>): TWorkflowRunStepDetail => ({
  kind: "http_request",
  mode: readAs(ZWorkflowHttpResponseMode, output.mode),
  request: pickRequest(output.request),
  response: pickResponse(output),
  delivery: readAs(ZWorkflowRunHttpDelivery, output.delivery),
  testSample: readAs(ZTestSample, output.testSample),
  attempts: readAs(ZAttempts, output.attempts),
  error: readAs(ZString, output.error),
});

const ZEmbeddedValues = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

/** What a Create invite step kept (ADR 0081): never the link, only its masked form. */
const describeCreateInvite = (
  input: Record<string, unknown>,
  output: Record<string, unknown>
): TWorkflowRunStepDetail => ({
  kind: "create_invite",
  surveyId: readAs(ZString, output.surveyId) ?? readAs(ZString, input.surveyId),
  inviteId: readAs(ZString, output.inviteId),
  created: readAs(z.boolean(), output.created),
  contactId: readAs(ZString, output.contactId),
  externalReference: readAs(ZString, output.externalReference),
  expiresAt: readAs(z.iso.datetime(), output.expiresAt),
  link: readAs(ZString, output.link),
  embeddedData: readAs(ZEmbeddedValues, output.embeddedData),
});

const describeLog = (log: WorkflowRunLogRow): TWorkflowRunStepDetail | null => {
  const { input, output } = log;
  switch (log.stepType) {
    case "if_else":
      return describeIfElse(output);
    case "filter":
      return describeFilter(output);
    case "switch":
      return describeSwitch(output);
    case "send_email":
      return describeSendEmail(input, output);
    case "http_request":
      return describeHttpRequest(output);
    case "create_invite":
      return describeCreateInvite(input, output);
    default:
      return null;
  }
};

const toIso = (date: Date | null): string | null => (date ? date.toISOString() : null);

/**
 * The run's steps in walk order, then the steps on branches it did not take. `withDetail: false` (a run
 * whose content was deleted) keeps each step's status and timing and leaves `detail` null.
 */
export const describeWorkflowRunSteps = (
  logs: WorkflowRunLogRow[],
  notTaken: TWorkflowRunData["notTaken"],
  { withDetail = true }: { withDetail?: boolean } = {}
): TWorkflowRunStep[] => [
  ...logs.map((log) => ({
    stepId: log.stepId,
    stepType: log.stepType,
    status: log.status,
    error: log.error,
    startedAt: toIso(log.startedAt),
    finishedAt: toIso(log.finishedAt),
    // Written by the repair job on a step that was in progress when its run was interrupted (ADR 0088).
    outcomeUnknown: log.output.outcomeUnknown === true,
    detail: withDetail ? describeLog(log) : null,
  })),
  ...(notTaken ?? []).map((step) => ({
    stepId: step.stepId,
    stepType: step.stepType,
    status: "not_taken" as const,
    error: null,
    startedAt: null,
    finishedAt: null,
    outcomeUnknown: false,
    detail: null,
  })),
];
