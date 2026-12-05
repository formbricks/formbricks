"use client";

import type { TFunction } from "i18next";
import { CalendarClockIcon, type LucideIcon, VariableIcon, WebhookIcon } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WEBHOOK_VARIABLE_MAX_PATHS } from "@formbricks/workflows";
import {
  getResponseOptionIcon,
  getResponseSectionLabel,
} from "@/modules/ee/workflows/components/variable-picker/response-option-display";
import {
  type TWorkflowVariableGroup,
  type TWorkflowVariableListGroup,
  type TWorkflowVariableOption,
  type TWorkflowVariableTypeHint,
  filterWorkflowVariableGroups,
  getHighlightedWorkflowVariable,
  getWorkflowStepGroupLabel,
} from "@/modules/ee/workflows/lib/variable-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Input } from "@/modules/ui/components/input";

/** Viewport position to open at, e.g. a typed `@` in the JsonEditor. */
export interface TWorkflowVariablePickerAnchor {
  left: number;
  top: number;
  bottom: number;
}

interface WorkflowVariablePickerProps {
  groups: readonly TWorkflowVariableGroup[];
  onSelect: (option: TWorkflowVariableOption) => void;
  /** Closed without a pick: Escape, or a click outside. */
  onClose: () => void;
  /** Where to open; without it the menu opens where it is rendered, as in the kit Editor. */
  anchorRect?: TWorkflowVariablePickerAnchor | null;
  /** Opens the trigger, from the "send a sample payload" hint. */
  onOpenTrigger?: () => void;
  /** Paths already in the text, left out as the survey recall picker does. */
  excludedPaths?: readonly string[];
  /** Why the picker offers only some Variables, shown under the search. */
  note?: string;
}

export const getTypeHintLabel = (hint: TWorkflowVariableTypeHint, t: TFunction): string => {
  switch (hint) {
    case "text":
      return t("workspace.workflows.variable_type_text");
    case "number":
      return t("workspace.workflows.variable_type_number");
    case "boolean":
      return t("workspace.workflows.variable_type_boolean");
    case "list":
      return t("workspace.workflows.variable_type_list");
    case "object":
      return t("workspace.workflows.variable_type_object");
    case "empty":
      return t("workspace.workflows.variable_type_empty");
  }
};

const getGroupLabel = (group: TWorkflowVariableListGroup, t: TFunction): string => {
  switch (group.kind) {
    case "payload":
      return t("workspace.workflows.variable_group_payload");
    case "schedule":
      return t("workspace.workflows.schedule_trigger");
    case "response":
      return getResponseSectionLabel(group.section, t);
    case "step":
      return getWorkflowStepGroupLabel(group, t);
  }
};

const getOptionIcon = (group: TWorkflowVariableListGroup, option: TWorkflowVariableOption): LucideIcon => {
  if (group.kind === "payload") return WebhookIcon;
  if (group.kind === "schedule") return CalendarClockIcon;
  return getResponseOptionIcon(option.iconKey) ?? VariableIcon;
};

/**
 * The Variable picker (ENG-7113): the `@` menu of a workflow step field, in the survey recall
 * picker's look and keys — search on top, grouped rows, arrows move, Enter picks, Escape closes.
 * Groups come from `useWorkflowVariableGroups`; the field decides how a picked Variable is written.
 */
export const WorkflowVariablePicker = ({
  groups,
  onSelect,
  onClose,
  anchorRect,
  onOpenTrigger,
  excludedPaths,
  note,
}: Readonly<WorkflowVariablePickerProps>) => {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  // The row the author points at or moved to, which the line under the list describes.
  const [activePath, setActivePath] = useState<string | null>(null);
  // Picking also closes the menu; the close after a pick is not "closed without a pick".
  const hasPickedRef = useRef(false);
  const idPrefix = useId();
  const searchInputId = `${idPrefix}-search`;
  const itemId = (index: number) => `${idPrefix}-item-${index}`;

  const visibleGroups = useMemo(() => {
    if (!excludedPaths?.length) return groups;
    const excluded = new Set(excludedPaths);
    return groups.map((group) => ({
      ...group,
      options: group.options.filter((option) => !excluded.has(option.path)),
    }));
  }, [groups, excludedPaths]);

  const list = useMemo(() => filterWorkflowVariableGroups(visibleGroups, search), [visibleGroups, search]);
  const highlighted = getHighlightedWorkflowVariable(list, activePath);
  const payloadGroup = groups.find((group) => group.kind === "payload");
  const needsSample = payloadGroup?.kind === "payload" && !payloadGroup.hasSample;
  const isTruncated = payloadGroup?.kind === "payload" && payloadGroup.truncated;

  return (
    <DropdownMenu
      defaultOpen={true}
      modal={true}
      onOpenChange={(open) => {
        if (!open && !hasPickedRef.current) onClose();
      }}>
      <DropdownMenuTrigger className="z-10 cursor-pointer" asChild>
        <div
          className={anchorRect ? "pointer-events-none fixed h-0 w-0" : "flex w-full items-center"}
          style={anchorRect ? { left: anchorRect.left, top: anchorRect.bottom } : undefined}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="flex w-96 flex-col gap-2 bg-slate-50 p-3 text-xs text-slate-700"
        align="start"
        side="bottom"
        aria-label={t("workspace.workflows.variable_picker_label")}
        data-recall-dropdown>
        <Input
          id={searchInputId}
          placeholder={t("workspace.workflows.variable_picker_search")}
          className="w-full bg-white"
          onChange={(event) => setSearch(event.target.value)}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the picker opens on the user's @ or click; its search field takes focus then, as the survey recall picker's does
          autoFocus={true}
          value={search}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              document.getElementById(itemId(0))?.focus();
            }
          }}
        />
        {note && <p className="px-2 text-xs leading-5 text-slate-600">{note}</p>}
        <div className="max-h-72 overflow-x-hidden overflow-y-auto">
          {needsSample && (
            <div className="px-2 pt-2 pb-1">
              <p className="text-xs font-medium text-slate-500">
                {t("workspace.workflows.variable_group_payload")}
              </p>
              <p className="pt-1 text-sm text-slate-700">
                {t("workspace.workflows.variable_picker_no_sample")}
                {onOpenTrigger && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="font-medium text-slate-900 underline underline-offset-2"
                      onClick={onOpenTrigger}>
                      {t("workspace.workflows.variable_picker_open_trigger")}
                    </button>
                  </>
                )}
              </p>
            </div>
          )}
          {list.groups.map((group, groupIndex) => {
            const headingId = `${idPrefix}-group-${groupIndex}`;
            return (
              <DropdownMenuGroup key={headingId} aria-labelledby={headingId}>
                <p id={headingId} className="px-2 pt-2 pb-1 text-xs font-medium text-slate-500">
                  {getGroupLabel(group, t)}
                </p>
                {group.options.map((option) => {
                  const Icon = getOptionIcon(group, option);
                  const { index } = option;
                  return (
                    <DropdownMenuItem
                      id={index === null ? undefined : itemId(index)}
                      key={option.path}
                      disabled={!option.isPickable}
                      title={
                        option.isPickable
                          ? undefined
                          : t("workspace.workflows.variable_picker_list_not_supported")
                      }
                      onSelect={() => {
                        hasPickedRef.current = true;
                        onSelect(option);
                      }}
                      className="flex w-full cursor-pointer items-center rounded-md p-2 focus:bg-slate-200 focus:outline-hidden"
                      onFocus={() => setActivePath(option.path)}
                      onKeyDown={(event) => {
                        if (
                          (event.key === "ArrowUp" && index === 0) ||
                          (event.key === "ArrowDown" && index === list.pickableCount - 1)
                        ) {
                          event.preventDefault();
                          document.getElementById(searchInputId)?.focus();
                        }
                      }}>
                      <div className="mr-2 size-4 shrink-0 text-slate-500">
                        <Icon className="size-4" />
                      </div>
                      <p className="max-w-full overflow-hidden text-sm font-normal text-ellipsis whitespace-nowrap">
                        {option.label || t("common.no_text_found")}
                      </p>
                      <span className="ml-auto shrink-0 pl-2 font-mono text-xs text-slate-500">
                        {getTypeHintLabel(option.typeHint, t)}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuGroup>
            );
          })}
          {list.groups.length === 0 && !needsSample && (
            <p className="p-2 text-sm font-medium text-slate-700">
              {t("workspace.workflows.variable_picker_no_results")}
            </p>
          )}
          {isTruncated && (
            <p className="px-2 pt-2 text-xs text-slate-500">
              {t("workspace.workflows.variable_picker_truncated", { count: WEBHOOK_VARIABLE_MAX_PATHS })}
            </p>
          )}
        </div>
        {highlighted && (
          // The highlighted Variable's path and an example value: where an author sees the form of a
          // timestamp before inserting it.
          <div className="flex items-baseline gap-2 border-t border-slate-200 px-2 pt-2 text-xs text-slate-500">
            <span className="shrink-0 font-mono text-slate-700">{highlighted.path}</span>
            {highlighted.example && (
              <span className="min-w-0 truncate" title={highlighted.example}>
                {t("workspace.workflows.variable_picker_example", { example: highlighted.example })}
              </span>
            )}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
