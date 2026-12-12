"use client";

import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TopicTreeZodType } from "@formbricks/api-v3-schemas";
import { Button } from "@/modules/ui/components/button";
import { EmptyState } from "@/modules/ui/components/empty-state";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import { SearchBar } from "@/modules/ui/components/search-bar";
import { topicActions } from "../lib/topic-copy";
import { buildTopicTreeView } from "../lib/topic-presentation";
import { type TTopicEditSelection } from "./topic-edit-dialog";
import { TopicTreeBranch } from "./topic-tree-branch";

export const TopicTreePanel = ({
  tree,
  selectedId,
  onSelect,
  onEdit,
  recordCounts,
  canWrite,
  preview = false,
  lockedReason,
}: Readonly<{
  tree: TopicTreeZodType;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEdit?: (selection: TTopicEditSelection) => void;
  recordCounts?: Map<string, number>;
  canWrite: boolean;
  preview?: boolean;
  /** Set while a job runs: adding and editing topics is locked and this explains why. */
  lockedReason?: string;
}>) => {
  const { t } = useTranslation();
  const actions = topicActions(t);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const model = buildTopicTreeView(tree, search);
  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const select = (id: string) => {
    onSelect(id);
    setExpanded((previous) => new Set(previous).add(id));
  };
  return (
    <section className="min-w-0 rounded-lg border border-slate-200 bg-white">
      <div className="space-y-3 border-b border-slate-200 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">
            {preview
              ? t("workspace.unify.topic_management.private_preview")
              : t("workspace.unify.taxonomy_title")}
          </h2>
          {canWrite && onEdit && (
            <InfoTooltipRenderer
              delayDuration={0}
              shouldRender={Boolean(lockedReason)}
              tooltipContent={lockedReason}
              triggerClass="inline-flex">
              <Button
                variant="secondary"
                size="sm"
                disabled={Boolean(lockedReason)}
                className={lockedReason ? "pointer-events-none" : undefined}
                onClick={() => onEdit({ action: "add", topicId: tree.tree_id })}>
                <PlusIcon />
                {actions.add.label}
              </Button>
            </InfoTooltipRenderer>
          )}
        </div>
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder={t("workspace.unify.topic_management.search")}
        />
      </div>
      <div className="max-h-[650px] overflow-auto p-2">
        {tree.nodes.length === 1 ? (
          <EmptyState variant="simple" text={t("workspace.unify.topic_management.empty_tree")} />
        ) : (
          <TopicTreeBranch
            parentId={tree.tree_id}
            model={model}
            expanded={expanded}
            selectedId={selectedId}
            preview={preview}
            recordCounts={recordCounts}
            tree={tree}
            onEdit={canWrite ? onEdit : undefined}
            lockedReason={lockedReason}
            onToggle={toggle}
            onSelect={select}
          />
        )}
        {search.trim() && model.visible.size === 0 && (
          <EmptyState variant="simple" text={t("workspace.unify.topic_management.no_search_results")} />
        )}
      </div>
      {!preview && (
        <p className="border-t border-slate-100 p-3 text-xs text-slate-500">
          {t("workspace.unify.topic_management.overlapping_counts")}
        </p>
      )}
    </section>
  );
};
