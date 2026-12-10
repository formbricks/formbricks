"use client";

import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import type { TTopicTreeView } from "../lib/topic-presentation";

type TBranchProps = {
  parentId: string;
  model: TTopicTreeView;
  expanded: Set<string>;
  selectedId: string | null;
  preview: boolean;
  recordCounts?: Map<string, number>;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
};
export const TopicTreeBranch = (props: Readonly<TBranchProps>) => (
  <>
    {(props.model.children.get(props.parentId) ?? []).map((id) => (
      <TopicTreeRow key={id} {...props} id={id} />
    ))}
  </>
);

const TopicTreeRow = (props: Readonly<TBranchProps & { id: string }>) => {
  const { t } = useTranslation();
  const { id, model, expanded, selectedId, preview, recordCounts, onToggle, onSelect } = props;
  const node = model.nodes.get(id);
  if (!node || (model.searching && !model.visible.has(id))) return null;
  const hasChildren = Boolean(model.children.get(id)?.length);
  const isOpen = model.searching || expanded.has(id);
  const selected = id === selectedId;
  return (
    <div>
      <div
        className={cn(
          "flex items-center gap-1 rounded-md py-1 pr-2",
          selected ? "bg-slate-100" : "hover:bg-slate-50"
        )}
        style={{ paddingLeft: (node.level - 1) * 16 + 4 }}>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn(!hasChildren && "invisible")}
          disabled={!hasChildren}
          aria-expanded={hasChildren ? isOpen : undefined}
          aria-label={isOpen ? t("workspace.unify.taxonomy_collapse") : t("workspace.unify.taxonomy_expand")}
          onClick={() => onToggle(id)}>
          <ChevronRightIcon className={cn(isOpen && "rotate-90")} />
        </Button>
        <Button
          variant="ghost"
          className="h-auto min-w-0 flex-1 justify-start py-1 text-left whitespace-normal"
          aria-pressed={selected}
          title={model.paths.get(id)}
          onClick={() => onSelect(id)}>
          <span className="break-words">{node.label}</span>
        </Button>
        {!preview && (
          <span className="shrink-0 text-xs text-slate-500">
            {recordCounts?.get(id)?.toLocaleString() ?? "—"}
          </span>
        )}
      </div>
      {hasChildren && isOpen && <TopicTreeBranch {...props} parentId={id} />}
    </div>
  );
};
