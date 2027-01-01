"use client";

import { arrayMove } from "@dnd-kit/sortable";
import { type Row, VisibilityState, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TResponseTableData, TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import {
  ResponseToolbar,
  type TResponseToolbarState,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/ResponseToolbar";
import { ExportModal } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/export-modal";
import { useResponseFilter } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import {
  ResponseCardModal,
  type TResponseCardModalHandle,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponseCardModal";
import { generateResponseTableColumns } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/components/ResponseTableColumns";
import { readLocalStorage, writeLocalStorage } from "@/lib/localStorage";
import { deleteResponses } from "@/modules/analysis/components/SingleResponseCard/lib/delete-responses";
import { BulkOutcomeActions } from "@/modules/analysis/response-outcome/components/bulk-outcome-actions";
import type { TOutcomeActions } from "@/modules/analysis/response-outcome/lib/outcome";
import { useInProgressWarning } from "@/modules/finish-later/hooks/use-in-progress-warning";
import { SelectedRowSettings } from "@/modules/ui/components/data-table/components/selected-row-settings";
import { ListTable } from "@/modules/ui/components/table-toolbar";
import { useColumnSizing } from "@/modules/ui/components/table-toolbar/hooks/use-table-column-state";
import { buildColumnSettings } from "@/modules/ui/components/table-toolbar/lib/column-settings";
import { useViewerTimeZone } from "@/modules/ui/hooks/use-viewer-time-zone";
import { reconcileColumnOrder, seedReservedColumnVisibility } from "../lib/column-state";

/** Pinned to the left while the table scrolls sideways, in this order. */
const PINNED_COLUMNS = ["select", "createdAt"];

interface ResponseTableProps {
  data: TResponseTableData[];
  survey: TSurvey;
  responses: TResponseWithQuotas[] | null;
  user?: TUser;
  environmentTags: TTag[];
  isReadOnly: boolean;
  fetchNextPage: () => void;
  hasMore: boolean;
  updateResponseList: (responseIds: string[]) => void;
  updateResponse: (responseId: string, updatedResponse: TResponseWithQuotas) => void;
  isFetchingFirstPage: boolean;
  locale: TUserLocale;
  isQuotasAllowed: boolean;
  quotas: TSurveyQuota[];
  toolbar: TResponseToolbarState;
  /** Marking and restoring Low quality, wired to the page's list. */
  outcomeActions: TOutcomeActions;
  /** Creatives open this survey: its table then shows "Opened by creative" by default. */
  isOpenedByCreatives: boolean;
  /** The response whose card is open on load: the one a response link opened (ADR 0089). */
  initialResponseId?: string | null;
  /** Called when the open card is closed or its response deleted. */
  onResponseClosed?: () => void;
}

/** The gear's column names: each column's text label, which its rendered header does not give. */
const getColumnLabels = (table: ReturnType<typeof useReactTable<TResponseTableData>>) =>
  table.getAllLeafColumns().flatMap((column) => {
    // eslint-disable-next-line typescript/no-unnecessary-type-assertion -- tsc 5.9, which typechecks apps/web, still needs it
    const label = (column.columnDef.meta as { label?: string } | undefined)?.label;
    return label ? [{ id: column.id, label }] : [];
  });

export const ResponseTable = ({
  data,
  survey,
  responses,
  user,
  environmentTags,
  isReadOnly,
  fetchNextPage,
  hasMore,
  updateResponseList,
  updateResponse,
  isFetchingFirstPage,
  locale,
  isQuotasAllowed,
  quotas,
  toolbar,
  outcomeActions,

  isOpenedByCreatives,
  initialResponseId,
  onResponseClosed,
}: Readonly<ResponseTableProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const { refreshAnalysisData } = useResponseFilter();
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [rowSelection, setRowSelection] = useState({});
  // The modal owns which response is open: a row click re-renders the modal, not this table's cells.
  const responseModalRef = useRef<TResponseCardModalHandle>(null);
  const openResponse = useCallback(
    (row: Row<TResponseTableData>) => responseModalRef.current?.open(row.id),
    []
  );
  const [isExpanded, setIsExpanded] = useState<boolean | null>(null);
  // Set while the Export modal is open for a selection of rows.
  const [exportResponseIds, setExportResponseIds] = useState<string[] | null>(null);
  const [columnOrder, setColumnOrder] = useState<string[]>([]);
  // The rows of the bulk delete dialog, kept after it closes so its warning stays while it fades out.
  const [bulkDelete, setBulkDelete] = useState<{ isOpen: boolean; responseIds: string[] }>({
    isOpen: false,
    responseIds: [],
  });
  const deleteWarning = useInProgressWarning({ surveyId: survey.id, ...bulkDelete });

  const showQuotasColumn = isQuotasAllowed && quotas.length > 0;
  const timeZone = useViewerTimeZone();
  // Generate columns
  const columns = useMemo(
    () =>
      generateResponseTableColumns(
        survey,
        isExpanded ?? false,
        isReadOnly,
        locale,
        t,
        showQuotasColumn,
        timeZone
      ),
    [survey, isExpanded, isReadOnly, locale, t, showQuotasColumn, timeZone]
  );

  // Save settings to localStorage when they change
  useEffect(() => {
    if (columnOrder.length > 0) {
      writeLocalStorage(`${survey.id}-columnOrder`, JSON.stringify(columnOrder));
    }
    if (Object.keys(columnVisibility).length > 0) {
      writeLocalStorage(`${survey.id}-columnVisibility`, JSON.stringify(columnVisibility));
    }
    if (isExpanded !== null) {
      writeLocalStorage(`${survey.id}-rowExpand`, JSON.stringify(isExpanded));
    }
  }, [columnOrder, columnVisibility, isExpanded, survey.id]);

  const sizing = useColumnSizing(`${survey.id}-columnSizing`);

  // React Table instance
  const table = useReactTable({
    data,
    columns,
    getRowId: (originalRow) => originalRow.responseId,
    getCoreRowModel: getCoreRowModel(),
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    onColumnOrderChange: setColumnOrder,
    manualPagination: true,
    defaultColumn: { size: 300 },
    state: {
      columnOrder,
      columnVisibility,
      rowSelection,
      columnPinning: { left: PINNED_COLUMNS },
      columnSizing: sizing.columnSizing,
    },
    ...sizing.tableOptions,
  });

  const defaultColumnOrder = useMemo(() => table.getAllLeafColumns().map((d) => d.id), [table]);

  useEffect(() => {
    const savedColumnOrder = readLocalStorage(`${survey.id}-columnOrder`);
    const savedColumnVisibility = readLocalStorage(`${survey.id}-columnVisibility`);
    const savedExpandedSettings = readLocalStorage(`${survey.id}-rowExpand`);

    // Reconciled rather than adopted wholesale (ENG-2540): the settings modal iterates THIS array, so
    // a column id the saved order has never seen used to get no toggle and no drag handle at all.
    const parsedOrder = savedColumnOrder ? (JSON.parse(savedColumnOrder) as string[]) : [];
    setColumnOrder(
      parsedOrder.length > 0 ? reconcileColumnOrder(parsedOrder, defaultColumnOrder) : defaultColumnOrder
    );

    // Seeded whether or not anything was saved: a reserved column absent from `columnVisibility` is
    // visible in TanStack, so the `secondary` ones need an explicit `false` to start hidden.
    setColumnVisibility(
      seedReservedColumnVisibility(
        savedColumnVisibility ? (JSON.parse(savedColumnVisibility) as VisibilityState) : {},
        { isOpenedByCreatives }
      )
    );

    if (savedExpandedSettings === "true" || savedExpandedSettings === "false") {
      setIsExpanded(savedExpandedSettings === "true");
    }
  }, [survey.id, defaultColumnOrder, isOpenedByCreatives]);

  // One batch-delete per 100 rows. A batch that deleted fewer than it was sent can't say which rows went,
  // so the list is reloaded from the server rather than guessed at.
  const deleteSelectedResponses = async (
    responseIds: string[],
    { decrementQuotas }: { decrementQuotas: boolean }
  ) => {
    const result = await deleteResponses({
      workspaceId: survey.workspaceId,
      ids: responseIds,
      decrementQuotas,
    });
    if (!result.isShort) return result;
    // Awaited, so the dialog stays open until the list shows what the server holds. The reload replaces
    // the rows and refetches the match count, so the bar gets no ids to pass to `updateResponseList`,
    // which would count a second time. Only the server-rendered survey total (example responses, the
    // edit warning) is left to refresh.
    await refreshAnalysisData();
    router.refresh();
    return { ...result, deleted: [] };
  };

  // The selected-rows Download opens the Export modal scoped to the selection.
  const openExportForSelection = (responseIds: string[]) => setExportResponseIds(responseIds);

  return (
    <div>
      <ResponseToolbar
        survey={survey}
        {...toolbar}
        className="mb-3"
        settings={{
          toggles: [
            {
              id: "expand-rows",
              label: t("common.expand_rows"),
              checked: isExpanded ?? false,
              onCheckedChange: setIsExpanded,
            },
          ],
          columns: {
            items: buildColumnSettings(
              getColumnLabels(table),
              // Date is pinned to the left of the table, so it leads the gear's list too.
              ["createdAt", ...columnOrder.filter((id) => id !== "createdAt")],
              columnVisibility,
              ["createdAt"]
            ),
            onVisibilityChange: (id, visible) =>
              setColumnVisibility((current) => ({ ...current, [id]: visible })),
            onMove: (activeId, overId) =>
              setColumnOrder((order) => {
                const from = order.indexOf(activeId);
                const to = order.indexOf(overId);
                return from === -1 || to === -1 ? order : arrayMove(order, from, to);
              }),
          },
        }}
        selectionContent={
          table.getFilteredSelectedRowModel().rows.length > 0 ? (
            <SelectedRowSettings
              table={table}
              updateRowList={updateResponseList}
              type="response"
              deleteRowsAction={deleteSelectedResponses}
              deleteWarning={deleteWarning.text}
              isDeleteCheckPending={deleteWarning.isChecking}
              onDeleteDialogOpenChange={(isOpen, responseIds) =>
                setBulkDelete((current) => (isOpen ? { isOpen, responseIds } : { ...current, isOpen }))
              }
              downloadRowsAction={openExportForSelection}
              isQuotasAllowed={isQuotasAllowed}
              renderExtraActions={(selectionTable) =>
                isReadOnly ? null : (
                  <BulkOutcomeActions
                    table={selectionTable}
                    workspaceId={survey.workspaceId}
                    actions={outcomeActions}
                  />
                )
              }
            />
          ) : undefined
        }
      />
      <ListTable
        table={table}
        testId="response-table"
        shouldVirtualizeRows
        isLoading={isFetchingFirstPage}
        hasFilters={toolbar.filterState.hasFilters}
        onClearFilters={toolbar.filterState.clearFilters}
        // A row opens that response's card; its checkbox and links keep their own clicks.
        onRowClick={openResponse}
        isExpanded={isExpanded ?? false}
        hasNextPage={hasMore && data.length > 0}
        onLoadMore={fetchNextPage}
        pinnedColumnIds={PINNED_COLUMNS}
      />

      {responses && (
        <ResponseCardModal
          handleRef={responseModalRef}
          initialResponseId={initialResponseId}
          onResponseClosed={onResponseClosed}
          survey={survey}
          responses={responses}
          matchCount={toolbar.matchCount}
          listedCount={isFetchingFirstPage || !toolbar.filterState.isReady ? null : data.length}
          user={user}
          environmentTags={environmentTags}
          isReadOnly={isReadOnly}
          outcomeActions={outcomeActions}
          updateResponse={updateResponse}
          updateResponseList={updateResponseList}
          locale={locale}
        />
      )}
      <ExportModal
        open={exportResponseIds !== null}
        onOpenChange={(open) => {
          if (!open) setExportResponseIds(null);
        }}
        surveyId={survey.id}
        scope={{ responseIds: exportResponseIds ?? [] }}
      />
    </div>
  );
};
