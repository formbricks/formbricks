"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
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
import { getTaxonomyRun } from "../lib/api-client";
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
import { TopicTreePanel } from "./topic-tree-panel";
import { TopicsSubtopicsGate } from "./topics-subtopics-gate";

type TTopicsProps = {
  workspaceId: string;
  directoryMap: Record<string, string>;
  canCompute: boolean;
  canWrite: boolean;
  canStartOver: boolean;
};

export const TopicsSubtopicsContainer = (props: Readonly<TTopicsProps>) => {
  const { t } = useTranslation();
  const [directoryId, setDirectoryId] = useState(Object.keys(props.directoryMap)[0] ?? "");
  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("workspace.unify.feedback_data")}>
        <UnifyConfigNavigation workspaceId={props.workspaceId} activeId="taxonomy" />
      </PageHeader>
      <TopicsDataset
        key={directoryId}
        {...props}
        directoryId={directoryId}
        onDirectoryChange={setDirectoryId}
      />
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
  directoryMap,
  directoryId,
  onDirectoryChange,
  canCompute,
  canWrite,
  canStartOver,
}: Readonly<
  TTopicsProps & {
    directoryId: string;
    onDirectoryChange: (id: string) => void;
  }
>) => {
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
  const runGone = metadata.error instanceof V3ApiError && metadata.error.status === 404;
  const runStatus = metadata.data?.status ?? latestRun?.status;
  const running =
    job.data?.state === "queued" ||
    job.data?.state === "running" ||
    (!tree && !runGone && (runStatus === "pending" || runStatus === "running"));
  const busy = initial.isPending || processing.isPending;
  const generate = () => {
    if (tree) {
      processing.mutate("refresh");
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
        directoryMap={directoryMap}
        directoryId={directoryId}
        onDirectoryChange={onDirectoryChange}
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
        directoryMap={directoryMap}
        directoryId={directoryId}
        onDirectoryChange={onDirectoryChange}
        textRecordCount={gate.totalOpenTextRecords}
        hasActiveTree={Boolean(tree)}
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
      />
      {gate.showEarlyTreeNote && (
        <Alert variant="warning" size="small">
          <AlertDescription>{t("workspace.unify.taxonomy_early_tree_note")}</AlertDescription>
        </Alert>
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
      {job.data && (
        <TopicJobPanel
          job={job.data}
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
      {tree && (
        <p className="text-sm text-slate-500">{t("workspace.unify.topic_management.refresh_description")}</p>
      )}
      <TopicEligibilityCounts excludedCount={fields.data?.excludedCount} />
      <TopicPolicyPanel
        canCompute={canCompute}
        scope={scope}
        canWrite={canWrite}
        hasTree={Boolean(tree)}
        onSelect={setChosenNodeId}
      />
      {topics.isLoading && <LoadingSpinner />}
      {!topics.isLoading && tree && (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <TopicTreePanel
            tree={tree}
            selectedId={selected?.id ?? null}
            onSelect={setChosenNodeId}
            onEdit={setEdit}
            canWrite={canWrite}
            recordCounts={recordCounts}
          />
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
