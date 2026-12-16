"use client";

import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TopicTreeZodType } from "@formbricks/api-v3-schemas";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import type { TTopicTreeView } from "../lib/topic-presentation";
import type { TTopicEditSelection } from "./topic-edit-dialog";
import { TopicRowMenu } from "./topic-row-menu";

type TBranchProps = {
  parentId: string;
  model: TTopicTreeView;
  expanded: Set<string>;
  selectedId: string | null;
  preview: boolean;
  recordCounts?: Map<string, number>;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
  tree: TopicTreeZodType;
  /** Set when the viewer can edit; each row then gets its ⋯ menu. */
  onEdit?: (selection: TTopicEditSelection) => void;
  /** Set while a job runs: edits are locked and this explains why. */
  lockedReason?: string;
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
  const {
    id,
    model,
    expanded,
    selectedId,
    preview,
    recordCounts,
    onToggle,
    onSelect,
    tree,
    onEdit,
    lockedReason,
  } = props;
  const node = model.nodes.get(id);
  if (!node || (model.searching && !model.visible.has(id))) return null;
  const hasChildren = Boolean(model.children.get(id)?.length);
  const isOpen = model.searching || expanded.has(id);
  const selected = id === selectedId;
  return (
    <div>
      <div
        className={cn(
          "group flex items-center gap-1 rounded-md py-1 pr-1",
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
        <TooltipRenderer tooltipContent={model.paths.get(id)} triggerClass="flex min-w-0 flex-1">
          <Button
            variant="ghost"
            className="h-auto min-w-0 flex-1 justify-start py-1 text-left whitespace-normal"
            aria-pressed={selected}
            onClick={() => onSelect(id)}>
            <span className="break-words">{node.label}</span>
          </Button>
        </TooltipRenderer>
        {!preview && (
          <span className="shrink-0 text-xs text-slate-500">
            {recordCounts?.get(id)?.toLocaleString() ?? "—"}
          </span>
        )}
        {onEdit && (
          <TopicRowMenu
            tree={tree}
            topicId={id}
            level={node.level}
            label={node.label}
            onEdit={onEdit}
            lockedReason={lockedReason}
          />
        )}
      </div>
      {hasChildren && isOpen && <TopicTreeBranch {...props} parentId={id} />}
    </div>
  );
};
