"use client";

import { FoldersIcon, LibraryIcon, Loader2Icon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { formatDateTimeForDisplay } from "@/lib/utils/datetime";
import { ActionMenuButton, type ActionMenuButtonItem } from "@/modules/ui/components/action-menu-button";
import { AiIcon } from "@/modules/ui/components/ai";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import type { TActiveTopicJob } from "../lib/active-job";

type TRunButtonProps = {
  hasActiveTree: boolean;
  canGenerate: boolean;
  canWrite: boolean;
  canStartOver: boolean;
  isGenerating: boolean;
  onGenerate: () => void;
  onStartOver: () => void;
  hasDraft: boolean;
  /** What is running now. Only one job at a time: while one runs, nothing else can start. */
  activeJob: TActiveTopicJob | null;
};

/** The one button that starts taxonomy work: Generate, the Regenerate menu, or what runs now. */
const TaxonomyRunButton = ({
  hasActiveTree,
  canGenerate,
  canWrite,
  canStartOver,
  isGenerating,
  onGenerate,
  onStartOver,
  hasDraft,
  activeJob,
}: Readonly<TRunButtonProps>) => {
  const { t } = useTranslation();
  if (activeJob) {
    const busyLabels: Record<TActiveTopicJob, string> = {
      initial: t("workspace.unify.topic_management.generating_topics"),
      refresh: t("workspace.unify.topic_management.refreshing_topics"),
      draft: t("workspace.unify.topic_management.building_draft"),
    };
    // Busy, not just loading: the label says what runs, and the button can't start another job.
    // A draft build reopens its dialog to follow progress; other jobs can't be touched while they run.
    const followsDraft = activeJob === "draft";
    return (
      <Button
        variant="ai-primary"
        aria-busy="true"
        disabled={!(followsDraft && canStartOver)}
        onClick={followsDraft ? onStartOver : undefined}>
        <Loader2Icon className="animate-spin" aria-hidden="true" />
        {busyLabels[activeJob]}
      </Button>
    );
  }
  if (!hasActiveTree) {
    if (!canWrite) return null;
    return (
      <Button variant="ai-primary" disabled={!canGenerate} loading={isGenerating} onClick={onGenerate}>
        <AiIcon tone="ai-light" />
        {t("workspace.unify.taxonomy_generate")}
      </Button>
    );
  }
  const items: ActionMenuButtonItem[] = [];
  if (canWrite)
    items.push({
      id: "refresh",
      icon: <RefreshCwIcon className="size-4" />,
      label: t("workspace.unify.topic_management.refresh_topics"),
      description: t("workspace.unify.topic_management.refresh_topics_description"),
      disabled: !canGenerate,
      onSelect: onGenerate,
    });
  if (canStartOver)
    items.push({
      id: "start-over",
      icon: <RotateCcwIcon className="size-4" />,
      label: hasDraft
        ? t("workspace.unify.topic_management.review_draft")
        : t("workspace.unify.topic_management.start_over"),
      description: hasDraft
        ? t("workspace.unify.topic_management.review_draft_description")
        : t("workspace.unify.topic_management.start_over_menu_description"),
      onSelect: onStartOver,
    });
  return (
    <ActionMenuButton
      variant="ai-primary"
      icon={<AiIcon tone="ai-light" />}
      label={t("workspace.unify.topic_management.regenerate")}
      loading={isGenerating}
      items={items}
    />
  );
};

export const TaxonomyControls = ({
  datasetSettingsHref,
  canManageDatasets,
  datasetName,
  knowledgeGraph,
  lastUpdatedAt,
  ...runButton
}: Readonly<
  TRunButtonProps & {
    datasetSettingsHref: string;
    /** Only roles that can manage Feedback Datasets get an active settings button. */
    canManageDatasets: boolean;
    /** The Feedback Dataset the taxonomy is built from, named in the dataset button's tooltip. */
    datasetName: string;
    /** The graph the tree is built with; its settings open for the same roles as Dataset settings. */
    knowledgeGraph: { name: string; href: string } | null;
    /** When the live taxonomy last changed (a topic edit or a finished Refresh). */
    lastUpdatedAt?: string;
  }
>) => {
  const { t, i18n } = useTranslation();
  const lastUpdated = lastUpdatedAt
    ? formatDateTimeForDisplay(new Date(lastUpdatedAt), i18n.resolvedLanguage ?? "en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;
  const knowledgeGraphLabel = knowledgeGraph
    ? t("workspace.unify.topic_management.built_with_knowledge_graph", { name: knowledgeGraph.name })
    : undefined;
  const datasetLabel = t("workspace.unify.topic_management.built_with_dataset", { name: datasetName });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {lastUpdated && (
          <Badge
            text={t("workspace.unify.topic_management.last_updated", { date: lastUpdated })}
            type="gray"
            size="tiny"
          />
        )}
        {!runButton.canWrite && (
          <Badge text={t("workspace.unify.taxonomy_read_only")} type="warning" size="tiny" />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {knowledgeGraph && (
          <InfoTooltipRenderer delayDuration={0} tooltipContent={knowledgeGraphLabel}>
            {canManageDatasets ? (
              <Button variant="secondary" size="icon" asChild>
                <Link href={knowledgeGraph.href} aria-label={knowledgeGraphLabel}>
                  <LibraryIcon className="size-4" />
                </Link>
              </Button>
            ) : (
              // A disabled button for other roles, like the Dataset button beside it.
              <Button variant="secondary" size="icon" disabled aria-label={knowledgeGraphLabel}>
                <LibraryIcon className="size-4" />
              </Button>
            )}
          </InfoTooltipRenderer>
        )}
        <InfoTooltipRenderer delayDuration={0} tooltipContent={datasetLabel}>
          {canManageDatasets ? (
            <Button variant="secondary" size="icon" asChild>
              <Link href={datasetSettingsHref} aria-label={datasetLabel}>
                <FoldersIcon className="size-4" />
              </Link>
            </Button>
          ) : (
            <Button variant="secondary" size="icon" disabled aria-label={datasetLabel}>
              <FoldersIcon className="size-4" />
            </Button>
          )}
        </InfoTooltipRenderer>
        <TaxonomyRunButton {...runButton} />
      </div>
    </div>
  );
};
