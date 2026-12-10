import type {
  CreateTaxonomyTopicRequestZodType,
  FeedbackRecordTopicAssignmentsZodType,
  MergeTaxonomyTopicRequestZodType,
  MoveTaxonomyTopicRequestZodType,
  RefreshTaxonomyRequestZodType,
  RemoveTaxonomyTopicRequestZodType,
  RenameTaxonomyTopicRequestZodType,
  TopicAutomationZodType,
  TopicMutationZodType,
  TopicProcessingJobZodType,
  TopicTreeZodType,
  TopicWeeklyAdditionsZodType,
} from "@formbricks/api-v3-schemas";
import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { SemanticSearchResultItem } from "@/modules/hub/types";
import { SEMANTIC_SEARCH_MIN_SCORE } from "../confidence";
import type { TTopicDraft, TTopicDraftReview } from "./draft-contract";

export type TTopicScope = { workspaceId: string; datasetId: string };
export type TTopicEdit =
  | { action: "add"; body: CreateTaxonomyTopicRequestZodType }
  | { action: "rename"; topicId: string; body: RenameTaxonomyTopicRequestZodType }
  | { action: "move"; topicId: string; body: MoveTaxonomyTopicRequestZodType }
  | { action: "merge"; topicId: string; body: MergeTaxonomyTopicRequestZodType }
  | { action: "remove"; topicId: string; body: RemoveTaxonomyTopicRequestZodType };
export type TTopicAction = TTopicEdit["action"];
const BASE = "/api/v3/taxonomy";
const DRAFTS = "/api/internal/taxonomy/drafts";

/** Existing authenticated Feedback Records gateway; resource access is checked for this dataset. */
export const searchTopicComments = (scope: TTopicScope, query: string, signal?: AbortSignal) =>
  sendApiRequest<SemanticSearchResultItem[]>(
    buildApiUrl("/api/v3/feedbackRecords/search/semantic", {
      limit: 20,
      min_score: SEMANTIC_SEARCH_MIN_SCORE,
    }),
    { method: "POST", body: { tenant_id: scope.datasetId, query }, signal }
  );

export const readTopicTree = async (scope: TTopicScope, signal?: AbortSignal) => {
  try {
    return await getApiData<TopicTreeZodType>(buildApiUrl(`${BASE}/topics`, scope), { signal });
  } catch (error) {
    if (error instanceof V3ApiError && error.status === 404) return null;
    throw error;
  }
};

export const editTopic = (edit: TTopicEdit) => {
  if (edit.action === "add")
    return sendApiRequest<TopicMutationZodType>(`${BASE}/topics`, { method: "POST", body: edit.body });
  const path = `${BASE}/topics/${encodeURIComponent(edit.topicId)}`;
  if (edit.action === "rename" || edit.action === "remove")
    return sendApiRequest<TopicMutationZodType>(path, {
      method: edit.action === "rename" ? "PATCH" : "DELETE",
      body: edit.body,
    });
  return sendApiRequest<TopicMutationZodType>(`${path}/${edit.action}`, { method: "POST", body: edit.body });
};

export const refreshTopics = (body: RefreshTaxonomyRequestZodType) =>
  sendApiRequest<TopicProcessingJobZodType>(`${BASE}/refresh`, { method: "POST", body });
export const readTopicJob = (scope: TTopicScope, jobId: string, signal?: AbortSignal) =>
  getApiData<TopicProcessingJobZodType>(buildApiUrl(`${BASE}/jobs/${encodeURIComponent(jobId)}`, scope), {
    signal,
  });
export const resumeTopicJob = (scope: TTopicScope, job: TopicProcessingJobZodType, mutationId: string) =>
  sendApiRequest<TopicProcessingJobZodType>(`${BASE}/jobs/${encodeURIComponent(job.id)}/resume`, {
    method: "POST",
    body: { ...scope, expectedRevision: job.tree_revision, mutationId },
  });
export const readTopicAutomation = (scope: TTopicScope, signal?: AbortSignal) =>
  getApiData<TopicAutomationZodType>(buildApiUrl(`${BASE}/automation`, scope), { signal });
export const setTopicAutomation = (scope: TTopicScope, enabled: boolean) =>
  sendApiRequest<TopicAutomationZodType>(`${BASE}/automation`, {
    method: "PATCH",
    body: { ...scope, enabled },
  });
export const readWeeklyTopics = (
  scope: TTopicScope,
  cursor?: { jobId: string; after: string },
  signal?: AbortSignal
) =>
  getApiData<TopicWeeklyAdditionsZodType>(buildApiUrl(`${BASE}/weekly-additions`, { ...scope, ...cursor }), {
    signal,
  });
export const readRecordTopics = (scope: TTopicScope, recordId: string, signal?: AbortSignal) =>
  getApiData<FeedbackRecordTopicAssignmentsZodType>(
    buildApiUrl(`${BASE}/assignments/${encodeURIComponent(recordId)}`, scope),
    { signal }
  );

export const readTopicDraft = (scope: TTopicScope, signal?: AbortSignal) =>
  getApiData<TTopicDraftReview | null>(buildApiUrl(DRAFTS, scope), { signal });
export const createTopicDraft = (body: RefreshTaxonomyRequestZodType) =>
  sendApiRequest<TTopicDraft>(DRAFTS, { method: "POST", body });
export const decideTopicDraft = (
  scope: TTopicScope,
  draftId: string,
  action: "apply" | "discard",
  mutationId: string
) =>
  sendApiRequest<TTopicDraft>(`${DRAFTS}/${encodeURIComponent(draftId)}/${action}`, {
    method: "POST",
    body: { ...scope, mutationId },
  });
export const resumeTopicDraft = (scope: TTopicScope, review: TTopicDraftReview, mutationId: string) =>
  sendApiRequest<TTopicDraftReview["job"]>(`${DRAFTS}/${encodeURIComponent(review.draft.id)}/resume`, {
    method: "POST",
    body: { ...scope, expectedRevision: review.job.tree_revision, mutationId },
  });
