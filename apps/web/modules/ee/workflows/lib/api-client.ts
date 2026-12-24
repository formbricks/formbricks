import type {
  TCreateWorkflowInput,
  TCreateWorkflowTestRunInput,
  TPatchWorkflowInput,
  TSendWorkflowTestRequestInput,
  TWorkflowDefinition,
  TWorkflowExpectedResponseResource,
  TWorkflowListItem,
  TWorkflowResource,
  TWorkflowRunListItem,
  TWorkflowRunResource,
  TWorkflowRunStatus,
  TWorkflowSampleList,
  TWorkflowSampleResource,
  TWorkflowSortBy,
  TWorkflowStatus,
  TWorkflowTestRequestResult,
  TWorkflowTriggerType,
  TWorkflowWebhookResource,
} from "@formbricks/workflows";
import { buildApiUrl, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { parseV3ApiError } from "@/modules/api/lib/v3-client";
import type { TWorkflowTestResponsePage } from "./test-run-responses";

/** The latest enabled version of a workflow, for "Discard changes". */
export type TPublishedWorkflowVersion = {
  version: number;
  publishedAt: string;
  definition: TWorkflowDefinition;
};

/**
 * The graph a run executed, for drawing it on the Runs tab: its version's for a live run, the draft a
 * Test run saved for a Test run, or none (`unknown`) for a Test run saved before runs kept their draft.
 */
export type TWorkflowRunDefinition =
  | { source: "version"; versionNumber: number; definition: TWorkflowDefinition }
  | { source: "test_run"; definition: TWorkflowDefinition }
  | { source: "unknown"; definition: null };

const JSON_HEADERS = { "Content-Type": "application/json" };

// Bound mutation calls so a stalled request can't leave the editor's save/transition spinner
// stuck indefinitely; the rejection surfaces as the normal save/lifecycle error toast.
export const MUTATION_TIMEOUT_MS = 15_000;

async function readWorkflowResponse(response: Response): Promise<TWorkflowResource> {
  if (!response.ok) {
    throw await parseV3ApiError(response);
  }

  const body = (await response.json()) as { data: TWorkflowResource };
  return body.data;
}

export interface TWorkflowListPage {
  data: TWorkflowListItem[];
  meta: {
    limit: number;
    nextCursor: string | null;
    // Workflows matching the filters; null unless the request asked for it (first page only).
    totalCount?: number | null;
  };
}

export interface TWorkflowListFilters {
  nameContains?: string;
  statusIn?: TWorkflowStatus[];
  sortBy?: TWorkflowSortBy;
}

export function buildWorkflowListSearchParams({
  workspaceId,
  limit,
  cursor,
  filters,
  includeTotalCount,
}: {
  workspaceId: string;
  limit: number;
  cursor?: string | null;
  filters?: TWorkflowListFilters;
  includeTotalCount?: boolean;
}): URLSearchParams {
  const searchParams = new URLSearchParams();

  searchParams.set("workspaceId", workspaceId);
  searchParams.set("limit", String(limit));

  if (filters?.sortBy) {
    searchParams.set("sortBy", filters.sortBy);
  }

  if (cursor) {
    searchParams.set("cursor", cursor);
  }

  if (includeTotalCount) {
    searchParams.set("includeTotalCount", "true");
  }

  const trimmedName = filters?.nameContains?.trim();
  if (trimmedName) {
    searchParams.set("filter[name][contains]", trimmedName);
  }

  filters?.statusIn?.forEach((status) => {
    searchParams.append("filter[status][in]", status);
  });

  return searchParams;
}

export async function listWorkflows({
  workspaceId,
  limit,
  cursor,
  filters,
  includeTotalCount,
  signal,
}: {
  workspaceId: string;
  limit: number;
  cursor?: string | null;
  filters?: TWorkflowListFilters;
  includeTotalCount?: boolean;
  signal?: AbortSignal;
}): Promise<TWorkflowListPage> {
  const response = await fetch(
    `/api/v3/workflows?${buildWorkflowListSearchParams({ workspaceId, limit, cursor, filters, includeTotalCount }).toString()}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );

  if (!response.ok) {
    throw await parseV3ApiError(response);
  }

  return (await response.json()) as TWorkflowListPage;
}

export async function createWorkflow(input: TCreateWorkflowInput): Promise<TWorkflowResource> {
  const response = await fetch("/api/v3/workflows", {
    method: "POST",
    cache: "no-store",
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });

  return readWorkflowResponse(response);
}

export async function getWorkflow(workflowId: string, signal?: AbortSignal): Promise<TWorkflowResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });

  return readWorkflowResponse(response);
}

/**
 * The workflow's Webhook Secret URL, last call and Sample payload (with the Variables it offers).
 * Write access only: the URL is a credential (ADR 0057).
 */
export async function getWorkflowWebhook(
  workflowId: string,
  signal?: AbortSignal
): Promise<TWorkflowWebhookResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}/webhook`, {
    method: "GET",
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    throw await parseV3ApiError(response);
  }

  const body = (await response.json()) as { data: TWorkflowWebhookResource };
  return body.data;
}

/**
 * A PATCH body: the fields to write, and optionally the `updatedAt` last read, which makes the write
 * conditional on the workflow not having changed since (409 otherwise, ENG-3080).
 */
export type TWorkflowSavePatch = TPatchWorkflowInput & { updatedAt?: string };

export async function updateWorkflow(
  workflowId: string,
  payload: TWorkflowSavePatch
): Promise<TWorkflowResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}`, {
    method: "PATCH",
    cache: "no-store",
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });

  return readWorkflowResponse(response);
}

export async function duplicateWorkflow(workflowId: string, name?: string): Promise<TWorkflowResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}/duplicate`, {
    method: "POST",
    cache: "no-store",
    headers: JSON_HEADERS,
    body: JSON.stringify(name ? { name } : {}),
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });

  return readWorkflowResponse(response);
}

async function postLifecycle(workflowId: string, action: string): Promise<TWorkflowResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}/${action}`, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });

  return readWorkflowResponse(response);
}

export const enableWorkflow = (workflowId: string) => postLifecycle(workflowId, "enable");
export const disableWorkflow = (workflowId: string) => postLifecycle(workflowId, "disable");
export const archiveWorkflow = (workflowId: string) => postLifecycle(workflowId, "archive");
export const unarchiveWorkflow = (workflowId: string) => postLifecycle(workflowId, "unarchive");

export async function deleteWorkflow(workflowId: string): Promise<void> {
  const response = await fetch(`/api/v3/workflows/${workflowId}`, {
    method: "DELETE",
    cache: "no-store",
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw await parseV3ApiError(response);
  }
}

export interface TWorkflowRunListPage {
  data: TWorkflowRunListItem[];
  meta: {
    limit: number;
    nextCursor: string | null;
  };
}

export interface TWorkflowRunListFilters {
  workflowId?: string;
  responseId?: string;
  statusIn?: TWorkflowRunStatus[];
  triggerTypeIn?: TWorkflowTriggerType[];
  isDryRun?: boolean;
}

export function buildWorkflowRunListSearchParams({
  workspaceId,
  limit,
  cursor,
  filters,
}: {
  workspaceId: string;
  limit: number;
  cursor?: string | null;
  filters?: TWorkflowRunListFilters;
}): URLSearchParams {
  const searchParams = new URLSearchParams();

  searchParams.set("workspaceId", workspaceId);
  searchParams.set("limit", String(limit));

  if (cursor) {
    searchParams.set("cursor", cursor);
  }

  if (filters?.workflowId) {
    searchParams.set("workflowId", filters.workflowId);
  }

  if (filters?.responseId) {
    searchParams.set("responseId", filters.responseId);
  }

  if (filters?.isDryRun !== undefined) {
    searchParams.set("filter[isDryRun][eq]", String(filters.isDryRun));
  }

  filters?.statusIn?.forEach((status) => {
    searchParams.append("filter[status][in]", status);
  });

  filters?.triggerTypeIn?.forEach((triggerType) => {
    searchParams.append("filter[triggerType][in]", triggerType);
  });

  return searchParams;
}

export async function listWorkflowRuns({
  workspaceId,
  limit,
  cursor,
  filters,
  signal,
}: {
  workspaceId: string;
  limit: number;
  cursor?: string | null;
  filters?: TWorkflowRunListFilters;
  signal?: AbortSignal;
}): Promise<TWorkflowRunListPage> {
  const response = await fetch(
    `/api/v3/workflows/runs?${buildWorkflowRunListSearchParams({ workspaceId, limit, cursor, filters }).toString()}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );

  if (!response.ok) {
    throw await parseV3ApiError(response);
  }

  return (await response.json()) as TWorkflowRunListPage;
}

export async function getWorkflowRun(runId: string, signal?: AbortSignal): Promise<TWorkflowRunResource> {
  const response = await fetch(`/api/v3/workflows/runs/${runId}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    throw await parseV3ApiError(response);
  }

  const body = (await response.json()) as { data: TWorkflowRunResource };
  return body.data;
}

/**
 * Runs the workflow's draft at once with fake effects (a Test run, ADR 0049) and answers with the
 * finished run. Without `payload` the server uses the workflow's Sample payload.
 */
export async function createWorkflowTestRun(
  workflowId: string,
  input: TCreateWorkflowTestRunInput
): Promise<TWorkflowRunResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}/test-runs`, {
    method: "POST",
    cache: "no-store",
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw await parseV3ApiError(response);
  }

  const body = (await response.json()) as { data: TWorkflowRunResource };
  return body.data;
}
async function readDataResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw await parseV3ApiError(response);
  }
  const body = (await response.json()) as { data: T };
  return body.data;
}

/** The workflow's samples: the expected payload and each HTTP request step's last Test request response. */
export async function listWorkflowSamples(
  workflowId: string,
  signal?: AbortSignal
): Promise<TWorkflowSampleList> {
  const response = await fetch(`/api/internal/workflows/${workflowId}/samples`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  return readDataResponse<TWorkflowSampleList>(response);
}

/**
 * One page of the trigger survey's responses, newest first, for a Response completed workflow's Test
 * run picker. The server reads the survey off the saved draft.
 */
export async function listWorkflowTestResponses({
  workflowId,
  cursor,
  signal,
}: {
  workflowId: string;
  cursor: string | null;
  signal?: AbortSignal;
}): Promise<TWorkflowTestResponsePage> {
  const query = cursor ? `?${new URLSearchParams({ cursor }).toString()}` : "";
  const response = await fetch(`/api/internal/workflows/${workflowId}/test-responses${query}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw await parseV3ApiError(response);
  }
  return (await response.json()) as TWorkflowTestResponsePage;
}

/** What a Send email step's Preview renders (ENG-7915): its unsaved subject, body and kit, and its Variables' names. */
export interface TWorkflowEmailPreviewRequest {
  subject: string;
  body: string;
  brandKitId?: string;
  labels: { id: string; label: string }[];
}

/** A Send email step's email rendered on the server in its kit, with placeholders for its Variables. */
export const fetchWorkflowEmailPreview = (
  workflowId: string,
  input: TWorkflowEmailPreviewRequest,
  signal?: AbortSignal
): Promise<{ subject: string; html: string }> =>
  sendApiRequest(buildApiUrl(`/api/internal/workflows/${workflowId}/email-previews`), {
    method: "POST",
    isRead: true,
    body: input,
    signal,
  });

/** The definition of the workflow's latest enabled version, or null if it was never enabled. */
export async function getPublishedWorkflowVersion(
  workflowId: string,
  signal?: AbortSignal
): Promise<TPublishedWorkflowVersion | null> {
  const response = await fetch(`/api/internal/workflows/${workflowId}/published-version`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  return readDataResponse<TPublishedWorkflowVersion | null>(response);
}

/** The definition a run executed: its version's, a Test run's saved draft, or none. */
export async function getWorkflowRunDefinition(
  workflowId: string,
  runId: string,
  signal?: AbortSignal
): Promise<TWorkflowRunDefinition> {
  const response = await fetch(`/api/internal/workflows/${workflowId}/runs/${runId}/definition`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  return readDataResponse<TWorkflowRunDefinition>(response);
}

/** Replaces the Webhook Secret URL; the old one stops working at once. */
export async function regenerateWorkflowWebhook(workflowId: string): Promise<TWorkflowWebhookResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}/webhook/regenerate`, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });
  return readDataResponse<TWorkflowWebhookResource>(response);
}

/** Replaces the Webhook trigger's Sample payload, e.g. with one pasted in the editor. */
export async function setWorkflowSample(
  workflowId: string,
  payload: Record<string, unknown>
): Promise<TWorkflowSampleResource> {
  const response = await fetch(`/api/v3/workflows/${workflowId}/sample`, {
    method: "PUT",
    cache: "no-store",
    headers: JSON_HEADERS,
    body: JSON.stringify({ payload }),
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });
  return readDataResponse<TWorkflowSampleResource>(response);
}

/** Reset payload: removes the Webhook trigger's expected payload and last call, so it waits for a new call. */
export async function resetWorkflowSample(workflowId: string): Promise<void> {
  const response = await fetch(`/api/internal/workflows/${workflowId}/webhook-sample`, {
    method: "DELETE",
    cache: "no-store",
    signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw await parseV3ApiError(response);
  }
}

/** Sets an HTTP request step's expected response body (ADR 0054): the body its API answers with. */
export async function setWorkflowExpectedResponse(
  workflowId: string,
  stepId: string,
  body: Record<string, unknown>
): Promise<TWorkflowExpectedResponseResource> {
  const response = await fetch(
    `/api/v3/workflows/${workflowId}/steps/${encodeURIComponent(stepId)}/expected-response`,
    {
      method: "PUT",
      cache: "no-store",
      headers: JSON_HEADERS,
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
    }
  );
  return readDataResponse<TWorkflowExpectedResponseResource>(response);
}

/**
 * Replaces one stored secret header value in place (ADR 0043). For an enabled workflow, whose
 * definition can't be edited: the enabled workflow uses the new value from its next run.
 */
export async function replaceWorkflowSecretHeader(
  workflowId: string,
  stepId: string,
  headerName: string,
  value: string
): Promise<void> {
  const response = await fetch(
    `/api/internal/workflows/${workflowId}/steps/${encodeURIComponent(stepId)}/secret-headers/${encodeURIComponent(headerName)}`,
    {
      method: "PUT",
      cache: "no-store",
      headers: JSON_HEADERS,
      body: JSON.stringify({ value }),
      signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
    }
  );
  if (!response.ok) {
    throw await parseV3ApiError(response);
  }
}

/** One real call of an HTTP request step ("Send test request"), from its draft settings. */
export async function sendWorkflowTestRequest(
  workflowId: string,
  stepId: string,
  input: TSendWorkflowTestRequestInput
): Promise<TWorkflowTestRequestResult> {
  const response = await fetch(
    `/api/v3/workflows/${workflowId}/steps/${encodeURIComponent(stepId)}/test-request`,
    {
      method: "POST",
      cache: "no-store",
      headers: JSON_HEADERS,
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(MUTATION_TIMEOUT_MS),
    }
  );
  return readDataResponse<TWorkflowTestRequestResult>(response);
}
