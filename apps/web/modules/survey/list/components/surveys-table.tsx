"use client";

import { type CellContext, type ColumnDef, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import type { TFunction } from "i18next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ComponentProps, createContext, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TSurveyStatus, TSurveyVisibility } from "@formbricks/types/surveys/types";
import type { TUserLocale } from "@formbricks/types/user";
import { DATE_DISPLAY_OPTIONS, formatDateForDisplay } from "@/lib/utils/datetime";
import { SurveyEditorLink } from "@/modules/survey/components/survey-editor-link";
import { useOpenSurveyEditor } from "@/modules/survey/lib/open-survey-editor";
import { getSurveyBadgeStatus } from "@/modules/survey/lib/status-change";
import { SurveyTypeIndicator } from "@/modules/survey/list/components/survey-type-indicator";
import type { surveyKeys } from "@/modules/survey/list/lib/query";
import type { TSurveyListItem } from "@/modules/survey/list/types/survey-overview";
import { getRestrictedAuthor } from "@/modules/survey/visibility/lib/collaborate";
import type { TSurveyVisibilityUiGate } from "@/modules/survey/visibility/lib/state";
import type { TSurveyVisibilityBlocker } from "@/modules/survey/visibility/types";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";
import { ListTable } from "@/modules/ui/components/table-toolbar";
import type { useTableColumnState } from "@/modules/ui/components/table-toolbar/hooks/use-table-column-state";
import type { TColumnLabel } from "@/modules/ui/components/table-toolbar/lib/column-settings";
import { useTimeSince } from "@/modules/ui/hooks/use-time-since";
import { useViewerTimeZone } from "@/modules/ui/hooks/use-viewer-time-zone";
import { SurveyDropDownMenu } from "./survey-dropdown-menu";
import { MakeVisibleStrip, SurveyNameCell, type TSurveyRowState, getSurveyRowState } from "./survey-row";

/** The columns the gear lists, in their default order. Name is locked; the row menu is not listed. */
export const getSurveyColumnLabels = (t: TFunction): TColumnLabel[] => [
  { id: "name", label: t("common.name") },
  { id: "status", label: t("common.status") },
  { id: "responses", label: t("workspace.surveys.completed_responses") },
  { id: "type", label: t("common.type") },
  { id: "createdAt", label: t("common.created_at") },
  { id: "updatedAt", label: t("common.updated_at") },
  { id: "createdBy", label: t("common.created_by") },
];

export const SURVEY_TABLE_COLUMN_IDS = [
  "name",
  "status",
  "responses",
  "type",
  "createdAt",
  "updatedAt",
  "createdBy",
  "actions",
];

type TSurveysTableProps = {
  surveys: TSurveyListItem[];
  isLoading: boolean;
  hasFilters: boolean;
  onClearFilters: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  columnOrder: string[];
  columnVisibility: Record<string, boolean>;
  /** Column widths and the resize options, from `useTableColumnState`. */
  columnSizing: ReturnType<typeof useTableColumnState>["columnSizing"];
  sizingOptions: ReturnType<typeof useTableColumnState>["sizingOptions"];
  workspaceBasePath: string;
  publicDomain: string;
  isReadOnly: boolean;
  locale: TUserLocale;
  surveyVisibilityGate: TSurveyVisibilityUiGate;
  listQueryKey: ReturnType<typeof surveyKeys.list>;
  deleteSurvey: (surveyId: string) => Promise<void>;
  updateSurveyStatus: (surveyId: string, status: TSurveyStatus) => Promise<void>;
  archiveSurvey: (surveyId: string) => Promise<void>;
  restoreSurvey: (surveyId: string) => Promise<void>;
  renameSurvey: (surveyId: string, name: string) => Promise<void>;
  updateSurveyVisibility: (surveyId: string, visibility: TSurveyVisibility) => Promise<void>;
  onVisibilityNotEnabled: () => void;
  onDeleteBlocked: (blockers: TSurveyVisibilityBlocker[]) => void;
};

type TSurveyColumnContext = Pick<TSurveysTableProps, "locale"> & {
  t: TFunction;
  timeSince: ReturnType<typeof useTimeSince>;
  timeZone: string;
  rowStates: Map<string, ReturnType<typeof getSurveyRowState>>;
};

/** What every row's menu shares; the row adds its survey. */
type TSurveyRowMenuProps = Omit<ComponentProps<typeof SurveyDropDownMenu>, "isReadOnly" | "survey"> &
  Readonly<{ rowStates: ReadonlyMap<string, TSurveyRowState> }>;

const SurveyRowMenuContext = createContext<TSurveyRowMenuProps | null>(null);

/**
 * The row menu's cell, defined once. `flexRender` mounts a cell function as a component, so a cell
 * written inline in the columns gets a new component type each time the columns are rebuilt — every
 * list render, since the handlers are new — and React remounts it: an open menu, or a dialog it opened,
 * closed under the user (ENG-7777). This cell keeps its type and reads what changes from context.
 */
const SurveyActionsCell = ({ row }: CellContext<TSurveyListItem, unknown>) => {
  const menuProps = useContext(SurveyRowMenuContext);
  if (!menuProps) throw new Error("SurveyActionsCell renders inside SurveysTable");
  const { rowStates, ...rowMenuProps } = menuProps;
  const isReadOnly = rowStates.get(row.id)?.isReadOnly ?? true;
  return (
    <div className="flex w-full justify-end">
      <SurveyDropDownMenu survey={row.original} isReadOnly={isReadOnly} {...rowMenuProps} />
    </div>
  );
};

/** The table's columns, built outside the component so each cell renderer is not a nested component. */
const getSurveyColumns = ({
  t,
  rowStates,
  locale,
  timeSince,
  timeZone,
}: TSurveyColumnContext): ColumnDef<TSurveyListItem>[] => [
  {
    id: "name",
    header: t("common.name"),
    meta: { label: t("common.name") },
    size: 235,
    cell: ({ row }) => {
      const state = rowStates.get(row.original.id);
      const nameCell = (
        <SurveyNameCell
          name={row.original.name}
          marker={state?.visibilityMarker ?? null}
          author={getRestrictedAuthor(row.original.access?.via === "owner", row.original.owner?.name ?? null)}
          collaborators={row.original.collaborators}
        />
      );
      // The name is the row's link, so the row opens with a keyboard and in a new tab too.
      const linkClassName =
        "flex min-w-0 items-center gap-1 font-medium text-slate-900 hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden";
      switch (state?.destination?.type) {
        case "editor":
          return (
            <SurveyEditorLink
              workspaceId={row.original.workspaceId}
              surveyId={row.original.id}
              className={linkClassName}>
              {nameCell}
            </SurveyEditorLink>
          );
        case "summary":
          return (
            <Link href={state.destination.href} className={linkClassName}>
              {nameCell}
            </Link>
          );
        default:
          return <div className="flex min-w-0 items-center gap-1 font-medium text-slate-900">{nameCell}</div>;
      }
    },
  },
  {
    id: "status",
    header: t("common.status"),
    meta: { label: t("common.status") },
    size: 185,
    cell: ({ row }) => <StatusBadge status={getSurveyBadgeStatus(row.original)} />,
  },
  {
    id: "responses",
    header: t("workspace.surveys.completed_responses"),
    meta: { label: t("workspace.surveys.completed_responses") },
    size: 125,
    cell: ({ row }) => <span className="text-slate-900">{row.original.completedResponseCount}</span>,
  },
  {
    id: "type",
    header: t("common.type"),
    meta: { label: t("common.type") },
    size: 150,
    cell: ({ row }) => <SurveyTypeIndicator type={row.original.type} />,
  },
  {
    id: "createdAt",
    header: t("common.created_at"),
    meta: { label: t("common.created_at") },
    size: 150,
    cell: ({ row }) => (
      <span className="truncate text-slate-500">
        {formatDateForDisplay(row.original.createdAt, locale, { ...DATE_DISPLAY_OPTIONS, timeZone })}
      </span>
    ),
  },
  {
    id: "updatedAt",
    header: t("common.updated_at"),
    meta: { label: t("common.updated_at") },
    size: 150,
    cell: ({ row }) => (
      <span className="truncate text-slate-500">{timeSince(row.original.updatedAt.toString(), locale)}</span>
    ),
  },
  {
    id: "createdBy",
    header: t("common.created_by"),
    meta: { label: t("common.created_by") },
    size: 150,
    cell: ({ row }) => <span className="truncate text-slate-500">{row.original.creator?.name ?? "—"}</span>,
  },
  {
    id: "actions",
    header: () => <span className="sr-only">{t("common.actions")}</span>,
    size: 64,
    cell: SurveyActionsCell,
  },
];

/** The Survey list as a real table (ENG-3541), so its columns can be shown, hidden and reordered. */
export const SurveysTable = ({
  surveys,
  isLoading,
  hasFilters,
  onClearFilters,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  columnOrder,
  columnVisibility,
  columnSizing,
  sizingOptions,
  workspaceBasePath,
  publicDomain,
  isReadOnly,
  locale,
  surveyVisibilityGate,
  listQueryKey,
  deleteSurvey,
  updateSurveyStatus,
  archiveSurvey,
  restoreSurvey,
  renameSurvey,
  updateSurveyVisibility,
  onVisibilityNotEnabled,
  onDeleteBlocked,
}: Readonly<TSurveysTableProps>) => {
  const { t } = useTranslation();
  const timeSince = useTimeSince();
  const timeZone = useViewerTimeZone();
  const router = useRouter();
  const openSurveyEditor = useOpenSurveyEditor();

  const rowStates = useMemo(
    () =>
      new Map(
        surveys.map((survey) => [
          survey.id,
          getSurveyRowState({
            survey,
            isWorkspaceReadOnly: isReadOnly,
            surveyVisibilityGate,
            workspaceBasePath,
          }),
        ])
      ),
    [surveys, isReadOnly, surveyVisibilityGate, workspaceBasePath]
  );

  const columns = useMemo(
    () => getSurveyColumns({ t, rowStates, locale, timeSince, timeZone }),
    [t, rowStates, locale, timeSince, timeZone]
  );

  const rowMenuProps = useMemo<TSurveyRowMenuProps>(
    () => ({
      publicDomain,
      isSurveyCreationDisabled: isReadOnly,
      rowStates,
      deleteSurvey,
      updateSurveyStatus,
      archiveSurvey,
      restoreSurvey,
      renameSurvey,
      surveyVisibilityGate,
      listQueryKey,
      onVisibilityNotEnabled,
      onDeleteBlocked,
    }),
    [
      publicDomain,
      isReadOnly,
      rowStates,
      deleteSurvey,
      updateSurveyStatus,
      archiveSurvey,
      restoreSurvey,
      renameSurvey,
      surveyVisibilityGate,
      listQueryKey,
      onVisibilityNotEnabled,
      onDeleteBlocked,
    ]
  );

  const table = useReactTable({
    data: surveys,
    columns,
    getRowId: (survey) => survey.id,
    getCoreRowModel: getCoreRowModel(),
    state: { columnOrder, columnVisibility, columnSizing },
    ...sizingOptions,
  });

  return (
    <SurveyRowMenuContext.Provider value={rowMenuProps}>
      <ListTable
        table={table}
        testId="survey-list-table"
        // Below this the card scrolls sideways, so Status and Type keep room for their labels (ENG-7083).
        minWidth={1150}
        isLoading={isLoading}
        hasFilters={hasFilters}
        onClearFilters={onClearFilters}
        isRowClickable={(row) => Boolean(rowStates.get(row.original.id)?.destination)}
        onRowClick={(row) => {
          const destination = rowStates.get(row.original.id)?.destination;
          if (destination?.type === "editor") {
            openSurveyEditor({ workspaceId: row.original.workspaceId, surveyId: row.original.id });
          } else if (destination) {
            router.push(destination.href);
          }
        }}
        renderRowAddon={(row) =>
          rowStates.get(row.original.id)?.canMakeVisible ? (
            <MakeVisibleStrip
              surveyId={row.original.id}
              updateSurveyVisibility={updateSurveyVisibility}
              onVisibilityNotEnabled={onVisibilityNotEnabled}
            />
          ) : null
        }
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        onLoadMore={onLoadMore}
      />
    </SurveyRowMenuContext.Provider>
  );
};
