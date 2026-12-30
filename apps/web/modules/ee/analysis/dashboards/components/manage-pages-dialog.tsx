"use client";

import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVerticalIcon, PlusIcon, TrashIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TDashboardPageAccess } from "@/modules/ee/analysis/lib/api-client";
import type { TDashboardPage } from "@/modules/ee/analysis/types/analysis";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { InfoTooltip } from "@/modules/ui/components/info-tooltip";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { focusOnOpen } from "@/modules/ui/lib/focus-on-open";
import { restrictToVerticalAxis } from "@/modules/ui/lib/restrict-to-vertical-axis";
import { PageNameInput } from "./page-name-input";

interface ManagePagesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pages: TDashboardPage[];
  onAddPage: () => void;
  onRenamePage: (pageId: string, name: string) => void;
  onMovePage: (activeId: string, overId: string) => void;
  /** Asks to delete a page; the caller confirms first. */
  onDeletePage: (pageId: string) => void;
  /** `null` for "All teams"; a list, possibly empty, limits the page to those teams. */
  onTeamsChange: (pageId: string, teamIds: string[] | null) => void;
  /** From the server; while it loads, or for someone who may not change limits, the pickers are read-only. */
  access: TDashboardPageAccess | undefined;
}

/**
 * Who sees a page: every team, or the ones picked. "Specific teams" with none picked is a limit too: no
 * Dashboard Viewer sees the page (an empty selection means no access, not "All teams").
 */
type TPageTeamsMode = "all" | "specific";

function PageRow({
  page,
  canDelete,
  access,
  onRenamePage,
  onDeletePage,
  onTeamsChange,
}: Readonly<{
  page: TDashboardPage;
  canDelete: boolean;
  access: TDashboardPageAccess | undefined;
  onRenamePage: ManagePagesDialogProps["onRenamePage"];
  onDeletePage: ManagePagesDialogProps["onDeletePage"];
  onTeamsChange: ManagePagesDialogProps["onTeamsChange"];
}>) {
  const { t } = useTranslation();
  const [isRenaming, setIsRenaming] = useState(false);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: page.id,
  });
  const teams = access?.teams ?? [];
  const canEdit = !!access?.canManageAccess;
  const toggleId = `page-teams-${page.id}`;
  const mode: TPageTeamsMode = page.limited ? "specific" : "all";

  return (
    <tr
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
      }}
      className="relative border-b border-slate-100 bg-white last:border-b-0">
      <td className="w-8 py-2 pl-2 align-top">
        <button
          type="button"
          className="mt-1.5 flex size-6 cursor-grab items-center justify-center rounded text-slate-400 hover:text-slate-700 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden active:cursor-grabbing"
          aria-label={t("workspace.analysis.dashboards.reorder_page", { page: page.name })}
          {...attributes}
          {...listeners}>
          <GripVerticalIcon className="size-4" />
        </button>
      </td>
      <td className="w-1/3 py-2 pr-3 align-top">
        {isRenaming ? (
          <PageNameInput
            className="mt-1 w-full"
            initialName={page.name}
            onSubmit={(name) => {
              onRenamePage(page.id, name);
              setIsRenaming(false);
            }}
            onCancel={() => setIsRenaming(false)}
          />
        ) : (
          <TooltipRenderer tooltipContent={t("common.rename")} triggerClass="flex max-w-full">
            <Button
              type="button"
              variant="ghost"
              className="mt-1.5 block h-auto max-w-full truncate rounded px-1 py-0 text-left text-sm font-medium text-slate-800 hover:bg-slate-100"
              aria-label={t("workspace.analysis.dashboards.rename_page", { page: page.name })}
              onClick={() => setIsRenaming(true)}>
              {page.name}
            </Button>
          </TooltipRenderer>
        )}
      </td>
      <td className="py-2 pr-2 align-top">
        <div className="flex flex-col gap-2">
          <span id={`${toggleId}-toggle-label`} className="sr-only">
            {t("workspace.analysis.dashboards.page_visible_to", { page: page.name })}
          </span>
          <TabToggle
            id={toggleId}
            value={mode}
            disabled={!canEdit}
            options={[
              { value: "all", label: t("workspace.analysis.dashboards.all_teams") },
              { value: "specific", label: t("workspace.analysis.dashboards.specific_teams") },
            ]}
            onChange={(next) => {
              // "All teams" drops the picks; "Specific teams" starts from none, so nobody sees the page
              // until a team is picked.
              if (next !== mode) onTeamsChange(page.id, next === "all" ? null : []);
            }}
          />
          {mode === "specific" && (
            <MultiSelect
              options={teams.map((team) => ({
                value: team.id,
                label: team.name,
                disabled: !team.selectable,
              }))}
              value={page.teamIds}
              onChange={(teamIds) => onTeamsChange(page.id, teamIds)}
              placeholder={t("workspace.analysis.dashboards.select_teams")}
              ariaLabelledBy={`${toggleId}-toggle-label`}
              disabled={!canEdit}
              readOnly={!canEdit}
              emptyMessage={
                teams.length === 0
                  ? t("workspace.analysis.dashboards.access_no_teams")
                  : t("workspace.analysis.dashboards.page_teams_no_match")
              }
            />
          )}
          {mode === "specific" && page.teamIds.length === 0 && (
            <p className="text-xs text-amber-700">{t("workspace.analysis.dashboards.page_teams_none")}</p>
          )}
        </div>
      </td>
      <td className="w-10 py-2 pr-2 align-top">
        {/* The last page can't be deleted: the button stays, disabled, and the tooltip says why. */}
        <TooltipRenderer
          tooltipContent={
            canDelete
              ? t("workspace.analysis.dashboards.delete_page", { page: page.name })
              : t("workspace.analysis.dashboards.cannot_delete_last_page")
          }>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="mt-0.5"
            // aria-disabled, not disabled: the button keeps its focus, so keyboard users reach the reason.
            aria-disabled={!canDelete}
            aria-label={t("workspace.analysis.dashboards.delete_page", { page: page.name })}
            onClick={() => {
              if (canDelete) onDeletePage(page.id);
            }}>
            <TrashIcon />
          </Button>
        </TooltipRenderer>
      </td>
    </tr>
  );
}

/**
 * Manage pages (ENG-7480, ENG-7481): rename, reorder by drag, delete, and limit which Dashboard Viewers see
 * each page: "All teams", or "Specific teams" picked from a list. Every change goes into the edit's draft
 * and is saved with the dashboard. The toggle and picker are enabled only for whom the server says may
 * change them; everyone else sees the limits read-only.
 */
export function ManagePagesDialog({
  open,
  onOpenChange,
  pages,
  onAddPage,
  onRenamePage,
  onMovePage,
  onDeletePage,
  onTeamsChange,
  access,
}: Readonly<ManagePagesDialogProps>) {
  const { t } = useTranslation();
  const pageRowsRef = useRef<HTMLTableSectionElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) onMovePage(String(active.id), String(over.id));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        width="wide"
        onOpenAutoFocus={(event) => focusOnOpen(event, pageRowsRef.current?.querySelector("button"))}>
        <DialogHeader>
          <DialogTitle>{t("workspace.analysis.dashboards.manage_pages")}</DialogTitle>
          <DialogDescription>{t("workspace.analysis.dashboards.manage_pages_description")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {/* Outside the table: DndContext renders its screen-reader hints as <div>s, invalid in a <table>. */}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={handleDragEnd}>
            <table className="w-full table-fixed">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
                  {/* eslint-disable-next-line jsx-a11y/control-has-associated-label -- spacer above the named drag handles */}
                  <th className="w-8" />
                  <th className="w-1/3 py-2 pr-3 font-medium">{t("workspace.analysis.dashboards.page")}</th>
                  <th className="py-2 pr-2 font-medium">
                    <span className="inline-flex items-center gap-1">
                      {t("workspace.analysis.dashboards.visible_to_dashboard_viewers_in")}
                      <InfoTooltip label={t("workspace.analysis.dashboards.page_limits_info_label")}>
                        {t("workspace.analysis.dashboards.page_limits_info")}
                      </InfoTooltip>
                    </span>
                  </th>
                  {/* eslint-disable-next-line jsx-a11y/control-has-associated-label -- spacer above the named page actions */}
                  <th className="w-10" />
                </tr>
              </thead>
              <SortableContext items={pages.map((page) => page.id)} strategy={verticalListSortingStrategy}>
                <tbody ref={pageRowsRef}>
                  {pages.map((page) => (
                    <PageRow
                      key={page.id}
                      page={page}
                      canDelete={pages.length > 1}
                      access={access}
                      onRenamePage={onRenamePage}
                      onDeletePage={onDeletePage}
                      onTeamsChange={onTeamsChange}
                    />
                  ))}
                </tbody>
              </SortableContext>
            </table>
          </DndContext>
        </DialogBody>
        <DialogFooter className="sm:justify-between">
          <Button type="button" variant="secondary" onClick={onAddPage}>
            <PlusIcon />
            {t("workspace.analysis.dashboards.add_page")}
          </Button>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("common.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
