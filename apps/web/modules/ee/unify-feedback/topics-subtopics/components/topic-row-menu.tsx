"use client";

import {
  CornerDownRightIcon,
  type LucideIcon,
  MergeIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TopicTreeZodType } from "@formbricks/api-v3-schemas";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import { Input } from "@/modules/ui/components/input";
import { MAX_TOPIC_LEVEL, topicDestinations, topicPaths } from "../lib/topic-presentation";
import type { TTopicEditSelection } from "./topic-edit-dialog";

/** "Move to…" / "Merge into…": a searchable list of the places the API accepts for this topic. */
const DestinationSubmenu = ({
  tree,
  topicId,
  action,
  icon: Icon,
  label,
  onEdit,
}: Readonly<{
  tree: TopicTreeZodType;
  topicId: string;
  action: "move" | "merge";
  icon: LucideIcon;
  label: string;
  onEdit: (selection: TTopicEditSelection) => void;
}>) => {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const paths = topicPaths(tree);
  const labelOf = (item: TopicTreeZodType["nodes"][number]) =>
    item.node_type === "root" ? t("workspace.unify.topic_management.top_level") : (paths.get(item.id) ?? "");
  const query = search.trim().toLowerCase();
  const parentId = tree.nodes.find((item) => item.id === topicId)?.parent_id;
  const accepted = topicDestinations(tree, { action, topicId });
  const destinations = accepted.filter(
    (item) =>
      (action !== "move" || item.id !== parentId) && (!query || labelOf(item).toLowerCase().includes(query))
  );
  // Merging is usually into a neighbour: list the siblings first, by their own name, then every topic.
  const siblings =
    action === "merge"
      ? accepted.filter(
          (item) => item.parent_id === parentId && (!query || item.label.toLowerCase().includes(query))
        )
      : [];
  const destinationItem = (item: TopicTreeZodType["nodes"][number], text: string) => (
    <DropdownMenuItem
      key={item.id}
      className="whitespace-normal"
      onClick={() => onEdit({ action, topicId, destinationId: item.id })}>
      {text}
    </DropdownMenuItem>
  );
  const sectionHeading = "px-2 pt-1.5 pb-1 text-xs font-medium text-slate-500";
  return (
    <DropdownMenuSub onOpenChange={(open) => !open && setSearch("")}>
      <DropdownMenuSubTrigger className="gap-x-2">
        <Icon className="size-4" />
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        {/* One scroll area: the box keeps the search field fixed, only the list scrolls. */}
        <DropdownMenuSubContent
          className="flex w-72 flex-col overflow-hidden p-1"
          // Opened by keyboard, the menu focuses itself; hand that focus to the search field.
          onFocus={(event) => {
            if (event.target === event.currentTarget) searchRef.current?.focus();
          }}>
          <Input
            ref={searchRef}
            // Typing must reach the field, not the menu's type-to-select. ArrowDown moves to the results.
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                listRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
              }
              if (event.key !== "Escape") event.stopPropagation();
            }}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("workspace.unify.topic_management.search_topics")}
            aria-label={t("workspace.unify.topic_management.search_topics")}
            className="mb-1 h-auto shrink-0 rounded-none border-0 border-b border-slate-100 px-2 py-2 text-sm focus:border-slate-100 focus:ring-0 focus:ring-offset-0"
          />
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
            {siblings.length > 0 && (
              <>
                <DropdownMenuLabel className={sectionHeading}>
                  {t("workspace.unify.topic_management.sibling_topics")}
                </DropdownMenuLabel>
                {siblings.map((item) => destinationItem(item, item.label))}
                <DropdownMenuSeparator />
                <DropdownMenuLabel className={sectionHeading}>
                  {t("workspace.unify.topic_management.all_topics")}
                </DropdownMenuLabel>
              </>
            )}
            {destinations.map((item) => destinationItem(item, labelOf(item)))}
            {destinations.length === 0 && (
              <p className="px-2 py-1.5 text-sm text-slate-500">
                {t("workspace.unify.topic_management.no_search_results")}
              </p>
            )}
          </div>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
};

/** The ⋯ menu on a topic row: every edit to that topic starts here. */
export const TopicRowMenu = ({
  tree,
  topicId,
  level,
  label,
  onEdit,
  lockedReason,
}: Readonly<{
  tree: TopicTreeZodType;
  topicId: string;
  level: number;
  /** Set while a job runs: the menu is disabled and this explains why. */
  lockedReason?: string;
  label: string;
  onEdit: (selection: TTopicEditSelection) => void;
}>) => {
  const { t } = useTranslation();
  if (lockedReason)
    return (
      <InfoTooltipRenderer
        delayDuration={0}
        tooltipContent={lockedReason}
        triggerClass="ml-1.5 inline-flex shrink-0">
        {/* The span takes the hover: a disabled button gets no pointer events of its own. */}
        <Button
          variant="outline"
          size="icon-sm"
          disabled
          className="pointer-events-none border-slate-200 bg-white"
          aria-label={t("workspace.unify.topic_management.topic_actions", { topic: label })}>
          <MoreHorizontalIcon />
        </Button>
      </InfoTooltipRenderer>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          // Always visible, on white with a border, so it reads as a control on any row.
          className="ml-1.5 shrink-0 border-slate-200 bg-white"
          aria-label={t("workspace.unify.topic_management.topic_actions", { topic: label })}>
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuItem className="gap-x-2" onClick={() => onEdit({ action: "rename", topicId })}>
          <PencilIcon className="size-4" />
          {t("workspace.unify.topic_management.rename")}
        </DropdownMenuItem>
        {level < MAX_TOPIC_LEVEL && (
          <DropdownMenuItem className="gap-x-2" onClick={() => onEdit({ action: "add", topicId })}>
            <PlusIcon className="size-4" />
            {t("workspace.unify.topic_management.add_subtopic")}
          </DropdownMenuItem>
        )}
        <DestinationSubmenu
          tree={tree}
          topicId={topicId}
          action="move"
          icon={CornerDownRightIcon}
          label={t("workspace.unify.topic_management.move_to")}
          onEdit={onEdit}
        />
        <DestinationSubmenu
          tree={tree}
          topicId={topicId}
          action="merge"
          icon={MergeIcon}
          label={t("workspace.unify.topic_management.merge_into")}
          onEdit={onEdit}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="gap-x-2 text-red-600 focus:text-red-600"
          onClick={() => onEdit({ action: "remove", topicId })}>
          <TrashIcon className="size-4" />
          {t("workspace.unify.topic_management.remove")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
