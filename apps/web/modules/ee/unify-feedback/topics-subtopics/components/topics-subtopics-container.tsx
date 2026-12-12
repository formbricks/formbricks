"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { V3ApiError, isAuthFailure } from "@/modules/api/lib/v3-client";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { EmptyState } from "@/modules/ui/components/empty-state";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { UnifyConfigNavigation } from "../../components/unify-config-navigation";
import { useTaxonomyFields } from "../hooks/use-taxonomy-fields";
import { NODE_RECORD_LIMIT, useTaxonomyNodeRecords } from "../hooks/use-taxonomy-node-records";
import { useTaxonomyRecordCounts } from "../hooks/use-taxonomy-record-counts";
import { useTaxonomyState } from "../hooks/use-taxonomy-state";
import { useTopicDraft, useTopicJob, useTopics } from "../hooks/use-topics";
import { getActiveTopicJob, isTopicGenerationRunning } from "../lib/active-job";
import { getTaxonomyRun } from "../lib/api-client";
import {
  dismissTopicJob,
  readDismissedTopicJob,
  subscribeToDismissedTopicJob,
} from "../lib/dismissed-job-store";
import { MIN_OPEN_TEXT_RECORDS, computeGate } from "../lib/gate";
import { taxonomyKeys } from "../lib/query";
import { topicRunFailure } from "../lib/topic-copy";
import { generateTopics, refreshTopics, resumeTopicJob } from "../lib/topics-api-client";
import { TaxonomyControls } from "./taxonomy-controls";
import { TaxonomyNodeRecords } from "./taxonomy-display/taxonomy-node-records";
import { TopicDraftDialog } from "./topic-draft-dialog";
import { type TTopicEditSelection, TopicEditDialog } from "./topic-edit-dialog";
import { TopicEligibilityCounts } from "./topic-eligibility-counts";
import { TopicJobPanel } from "./topic-job-panel";
import { TopicPolicyPanel } from "./topic-policy-panel";
import { TopicRefreshDialog } from "./topic-refresh-dialog";
import { TopicTreePanel } from "./topic-tree-panel";
import { TopicsSubtopicsGate } from "./topics-subtopics-gate";

type TTopicsProps = {
  workspaceId: string;
  datasetId: string;
  datasetName: string;
  organizationId: string;
  /** organization.manage: owners and managers, who open Dataset and Knowledge Graph settings. */
  canManageDatasets: boolean;
  knowledgeGraph: { id: string; name: string } | null;
  canCompute: boolean;
  canWrite: boolean;
  canStartOver: boolean;
};

export const TopicsSubtopicsContainer = (props: Readonly<TTopicsProps>) => {
  const { t } = useTranslation();
  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.unify.feedback_data")}>
        <UnifyConfigNavigation workspaceId={props.workspaceId} activeId="taxonomy" />
      </PageHeader>
      <TopicsDataset {...props} />
    </PageContentWrapper>
  );
};

const publicJobId = (params: Record<string, unknown> | undefined): string | null => {
  const value =
    params?.latest_public_job_id ??
    (params?.generation_mode === "draft" ? null : params?.classification_job_id);
  return typeof value === "string" ? value : null;
};

const TopicsDataset = ({
  workspaceId,
  datasetId: directoryId,
  datasetName,
  organizationId,
  canManageDatasets,
  knowledgeGraph,
  canCompute,
  canWrite,
  canStartOver,
}: Readonly<TTopicsProps>) => {
  const { t } = useTranslation();
  const client = useQueryClient();
  const scope = useMemo(() => ({ workspaceId, datasetId: directoryId }), [workspaceId, directoryId]);
  const legacyScope = useMemo(() => ({ directoryId, scopeType: "directory" as const }), [directoryId]);
  const fields = useTaxonomyFields({ workspaceId, directoryId });
  const legacyState = useTaxonomyState({ workspaceId, scope: legacyScope });
  const topics = useTopics(scope);
  const tree = topics.data;
  const latestRun = legacyState.data?.runs[0];
  const runId = tree?.run_id ?? latestRun?.id;
  // Run metadata carries the durable public-job cursor; private draft jobs use their separate review.
  const metadata = useQuery({
    queryKey: [...taxonomyKeys.all, "current-run", scope, runId],
    enabled: Boolean(runId),
    queryFn: ({ signal }) => getTaxonomyRun({ workspaceId, directoryId, runId: runId ?? "", signal }),
    refetchInterval: (query) => (isAuthFailure(query.state.error) ? false : 5000),
  });
  const serverJobId = publicJobId(metadata.data?.params ?? latestRun?.params);
  const [accepted, setAccepted] = useState<{ id: string; previous: string | null } | null>(null);
  const acceptedJobId = accepted?.previous === serverJobId ? accepted.id : serverJobId;
  const acceptJob = (id: string | null) => {
    if (id) setAccepted({ id, previous: serverJobId });
  };
  const job = useTopicJob(scope, acceptedJobId);
  const draft = useTopicDraft(scope, canStartOver);
  const [chosenNodeId, setChosenNodeId] = useState<string | null>(null);
  const selected =
    tree?.nodes.find((node) => node.id === chosenNodeId && node.node_type !== "root") ??
    tree?.nodes.find((node) => node.node_type !== "root") ??
    null;
  const [edit, setEdit] = useState<TTopicEditSelection | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  // When Apply finishes, the draft leaves the review (applied drafts aren't listed): say so, close the
  // dialog and reload the new live taxonomy. Watching here also covers a dialog closed while applying.
  // Only settled reads count, so a refetch in flight can't hide the switch.
  const draftState = draft.data?.draft.state;
  const previousDraftState = useRef(draftState);
  useEffect(() => {
    if (draft.isFetching) return;
    const was = previousDraftState.current;
    previousDraftState.current = draftState;
    if (was === "applying" && (draftState === undefined || draftState === "applied")) {
      toast.success(t("workspace.unify.topic_management.draft_applied"));
      setDraftOpen(false);
      void client.invalidateQueries({ queryKey: taxonomyKeys.all });
    }
  }, [draftState, draft.isFetching, client, t]);
  const records = useTaxonomyNodeRecords({ workspaceId, directoryId, nodeId: selected?.id ?? null });
  const counts = useTaxonomyRecordCounts({ workspaceId, directoryId, runId: tree?.run_id ?? null });
  const recordCounts = new Map((counts.data ?? []).map((entry) => [entry.node_id, entry.record_count]));
  const initial = useMutation({
    mutationFn: () => generateTopics(scope),
    onSettled: () => client.invalidateQueries({ queryKey: taxonomyKeys.all }),
  });
  const attempts = useRef(new Map<string, string>());
  const receipt = (key: string) => {
    let id = attempts.current.get(key);
    if (!id) {
      id = crypto.randomUUID();
      attempts.current.set(key, id);
    }
    return id;
  };
  const processing = useMutation({
    mutationFn: async (action: "refresh" | "resume") => {
      if (action === "resume" && job.data)
        return resumeTopicJob(
          scope,
          job.data,
          receipt(`resume:${job.data.id}:${job.data.budget.resume_count}`)
        );
      if (!tree) throw new Error("No current tree");
      return refreshTopics({
        ...scope,
        treeId: tree.tree_id,
        expectedRevision: tree.revision,
        mutationId: receipt(`refresh:${tree.tree_id}:${tree.revision}:${job.data?.id ?? "new"}`),
      });
    },
    onSuccess: (data) => acceptJob(data.id),
    onError: () => toast.error(t("workspace.unify.topic_management.processing_failed")),
    onSettled: () => client.invalidateQueries({ queryKey: taxonomyKeys.all }),
  });
  const gate = computeGate({
    fields: fields.data?.fields ?? [],
    hasDirectories: Boolean(directoryId),
    hasActiveTree: Boolean(tree),
    isLoading: fields.isLoading || topics.isLoading,
    isError: fields.isError || topics.isError,
    unavailable: fields.data?.unavailable ?? false,
  });
  const runStatus = metadata.data?.status ?? latestRun?.status;
  const generationInput = {
    job: job.data,
    hasTree: Boolean(tree),
    runStatus,
    runGone: metadata.error instanceof V3ApiError && metadata.error.status === 404,
  };
  const running = isTopicGenerationRunning(generationInput);
  const busy = initial.isPending || processing.isPending;
  const activeJob = getActiveTopicJob({ ...generationInput, draftState, isStarting: busy });
  const [refreshOpen, setRefreshOpen] = useState(false);
  // An ended job's card can be dismissed; remembered per dataset, so it stays hidden until the next job.
  // The server has no storage: the client reads it after hydration, so both renders match.
  const dismissedJobId = useSyncExternalStore(
    subscribeToDismissedTopicJob,
    () => readDismissedTopicJob(directoryId),
    () => null
  );
  const generate = () => {
    if (tree) {
      setRefreshOpen(true);
      return;
    }
    initial.mutate(undefined, {
      onSuccess: (data) => {
        acceptJob(data.id);
        toast.success(
          data.state === "running"
            ? t("workspace.unify.taxonomy_run_in_progress")
            : t("workspace.unify.taxonomy_run_started")
        );
      },
      onError: () => toast.error(t("workspace.unify.taxonomy_start_failed")),
    });
  };
  const readFailed = fields.isError || topics.isError || fields.data?.unavailable;
  if (gate.gateVariant)
    return (
      <TopicsSubtopicsGate
        variant="insufficient"
        excludedCount={fields.data?.excludedCount}
        workspaceId={workspaceId}
        current={gate.totalOpenTextRecords}
        total={MIN_OPEN_TEXT_RECORDS}
      />
    );
  return (
    <div className="space-y-4">
      {!canCompute && (
        <Alert variant="warning" size="small">
          <AlertDescription>
            {t("workspace.unify.topic_management.organization_ai_disabled")}
          </AlertDescription>
        </Alert>
      )}
      <TaxonomyControls
        datasetSettingsHref={`/organizations/${organizationId}/settings/feedback-directories?datasetId=${directoryId}`}
        canManageDatasets={canManageDatasets}
        datasetName={datasetName}
        knowledgeGraph={
          knowledgeGraph && {
            name: knowledgeGraph.name,
            href: `/organizations/${organizationId}/settings/knowledge-graphs?graphId=${knowledgeGraph.id}`,
          }
        }
        // While the tree loads, show Regenerate (disabled) rather than flashing "Generate taxonomy".
        hasActiveTree={Boolean(tree) || topics.isLoading}
        canGenerate={
          canCompute &&
          canWrite &&
          !busy &&
          !running &&
          !readFailed &&
          !topics.isLoading &&
          (Boolean(tree) || gate.totalOpenTextRecords >= MIN_OPEN_TEXT_RECORDS)
        }
        canWrite={canWrite}
        canStartOver={canStartOver}
        isGenerating={busy}
        onGenerate={generate}
        onStartOver={() => setDraftOpen(true)}
        hasDraft={Boolean(draft.data)}
        activeJob={activeJob}
        lastUpdatedAt={tree ? metadata.data?.updated_at : undefined}
      />
      {refreshOpen && (
        <TopicRefreshDialog
          recordCount={gate.totalOpenTextRecords}
          isStarting={processing.isPending}
          onClose={() => setRefreshOpen(false)}
          onConfirm={() => processing.mutate("refresh", { onSuccess: () => setRefreshOpen(false) })}
        />
      )}
      {readFailed && (
        <Alert variant="error" size="small">
          <AlertDescription>
            {fields.data?.unavailable
              ? t("workspace.unify.taxonomy_service_unavailable")
              : t("workspace.unify.taxonomy_load_failed")}
          </AlertDescription>
          <AlertButton
            onClick={() => {
              void fields.refetch();
              void topics.refetch();
            }}>
            {t("common.retry")}
          </AlertButton>
        </Alert>
      )}
      {job.data && job.data.id !== dismissedJobId && (
        <TopicJobPanel
          job={job.data}
          onDismiss={() => dismissTopicJob(directoryId, job.data.id)}
          canResume={canWrite && canCompute}
          onResume={() => processing.mutate("resume")}
          isResuming={processing.isPending}
        />
      )}
      {job.isError && (
        <Alert variant="warning" size="small">
          <AlertDescription>{t("workspace.unify.topic_management.progress_failed")}</AlertDescription>
          <AlertButton onClick={() => void job.refetch()}>{t("common.retry")}</AlertButton>
        </Alert>
      )}
      {!tree && runStatus === "failed" && (
        <Alert variant="error" size="small">
          <AlertDescription>
            {topicRunFailure(t, metadata.data?.error_code ?? latestRun?.error_code)}
          </AlertDescription>
        </Alert>
      )}
      <TopicPolicyPanel scope={scope} hasTree={Boolean(tree)} onSelect={setChosenNodeId} />
      {topics.isLoading && <LoadingSpinner />}
      {!topics.isLoading && tree && (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <TopicTreePanel
              tree={tree}
              selectedId={selected?.id ?? null}
              onSelect={setChosenNodeId}
              onEdit={setEdit}
              canWrite={canWrite}
              recordCounts={recordCounts}
              // Edits during a Refresh would leave it out of date, so they wait until it ends.
              lockedReason={
                activeJob === "refresh"
                  ? t("workspace.unify.topic_management.edits_locked_while_refreshing")
                  : undefined
              }
            />
            <TopicEligibilityCounts
              eligibleCount={gate.totalOpenTextRecords}
              excludedCount={fields.data?.excludedCount}
            />
            {gate.showEarlyTreeNote && (
              <Alert variant="warning">
                <AlertDescription>{t("workspace.unify.taxonomy_early_tree_note")}</AlertDescription>
              </Alert>
            )}
          </div>
          <TaxonomyNodeRecords
            workspaceId={workspaceId}
            datasetId={directoryId}
            node={selected}
            records={records.data?.records ?? []}
            limit={records.data?.limit ?? NODE_RECORD_LIMIT}
            recordCount={selected ? recordCounts.get(selected.id) : undefined}
            isLoading={records.isLoading}
            isFetching={records.isFetching}
            isError={records.isError}
            onRetry={() => void records.refetch()}
          />
        </div>
      )}
      {!topics.isLoading && !tree && !topics.isError && (
        <EmptyState
          variant="simple"
          text={
            running
              ? t("workspace.unify.topic_management.first_tree_processing")
              : t("workspace.unify.taxonomy_empty_no_active")
          }
        />
      )}
      {tree && edit && (
        <TopicEditDialog scope={scope} tree={tree} selection={edit} onClose={() => setEdit(null)} />
      )}
      {tree && draftOpen && canStartOver && (
        <TopicDraftDialog
          scope={scope}
          tree={tree}
          canCompute={canCompute}
          canBuild={gate.totalOpenTextRecords >= MIN_OPEN_TEXT_RECORDS}
          onClose={() => setDraftOpen(false)}
        />
      )}
    </div>
  );
};
