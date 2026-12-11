"use client";

import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TopicTreeZodType } from "@formbricks/api-v3-schemas";
import { Button } from "@/modules/ui/components/button";
import { EmptyState } from "@/modules/ui/components/empty-state";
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
}: Readonly<{
  tree: TopicTreeZodType;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEdit?: (selection: TTopicEditSelection) => void;
  recordCounts?: Map<string, number>;
  canWrite: boolean;
  preview?: boolean;
}>) => {
  const { t } = useTranslation();
  const actions = topicActions(t);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const model = buildTopicTreeView(tree, search);
  const selected = selectedId ? model.nodes.get(selectedId) : null;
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
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onEdit({ action: "add", topicId: tree.tree_id })}>
              <PlusIcon />
              {actions.add.label}
            </Button>
          )}
        </div>
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder={t("workspace.unify.topic_management.search")}
        />
        {canWrite && selected && onEdit && (
          <div
            className="flex flex-wrap gap-1"
            aria-label={t("workspace.unify.topic_management.edit_selected")}>
            {(
              [...(selected.level < 4 ? ["add" as const] : []), "rename", "move", "merge", "remove"] as const
            ).map((action) => (
              <Button
                key={action}
                variant="ghost"
                size="sm"
                onClick={() => onEdit({ action, topicId: selected.id })}>
                {actions[action].label}
              </Button>
            ))}
          </div>
        )}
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
