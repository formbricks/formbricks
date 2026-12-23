"use client";

import { type ColumnDef, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import type { TFunction } from "i18next";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { timeSince } from "@/lib/time";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { TruncationTooltip } from "@/modules/ui/components/info-tooltip";
import { Label } from "@/modules/ui/components/label";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";
import { Switch } from "@/modules/ui/components/switch";
import { ListTable, TableToolbar } from "@/modules/ui/components/table-toolbar";
import { useDistributionResponseShares } from "../hooks/use-distribution-stats";
import { useDistributionsList } from "../hooks/use-distributions";
import type { TDistribution } from "../lib/api-client";
import { getDistributionPath } from "../lib/paths";
import { NO_VALUE, formatStatsCount, formatStatsRate } from "../lib/stats-format";
import { DistributionRowMenu } from "./distribution-row-menu";
import { DistributionTypeIcon, getDistributionTypeLabel } from "./distribution-type";
import { NewDistributionMenu } from "./new-distribution-menu";
import { SurveyClosedNote } from "./survey-closed-note";

const SHOW_ARCHIVED_ID = "distributions-show-archived";

/** A draft has not been shared yet, so it has no numbers to show. */
const NumberCell = ({ distribution, value }: Readonly<{ distribution: TDistribution; value: string }>) => (
  <span className="text-slate-500 tabular-nums">{distribution.status === "draft" ? NO_VALUE : value}</span>
);

const getColumns = ({
  t,
  locale,
  workspaceId,
  canEdit,
  shares,
}: {
  t: TFunction;
  locale: string;
  workspaceId: string;
  canEdit: boolean;
  /** Each distribution's share of the survey's responses; absent while it loads. */
  shares: ReadonlyMap<string, number>;
}): ColumnDef<TDistribution>[] => [
  {
    id: "name",
    header: t("common.name"),
    size: 280,
    cell: ({ row }) => (
      <div className="flex min-w-0 items-center gap-2">
        <DistributionTypeIcon type={row.original.type} />
        <TruncationTooltip className="min-w-0 truncate font-medium text-slate-900">
          {row.original.name}
        </TruncationTooltip>
        {row.original.access === "invite_only" && (
          <Badge text={t("workspace.surveys.distributions.invite_only")} type="gray" size="tiny" />
        )}
      </div>
    ),
  },
  {
    id: "type",
    header: t("common.type"),
    size: 140,
    cell: ({ row }) => (
      <TruncationTooltip className="truncate text-slate-500">
        {getDistributionTypeLabel(row.original.type, t)}
      </TruncationTooltip>
    ),
  },
  {
    id: "status",
    header: t("common.status"),
    size: 120,
    cell: ({ row }) => <StatusBadge status={row.original.status} />,
  },
  {
    id: "opens",
    header: t("workspace.surveys.distributions.opens"),
    size: 100,
    cell: ({ row }) => (
      <NumberCell distribution={row.original} value={formatStatsCount(row.original.stats.opens, locale)} />
    ),
  },
  {
    id: "responses",
    header: t("common.responses"),
    size: 110,
    cell: ({ row }) => (
      <NumberCell
        distribution={row.original}
        value={formatStatsCount(row.original.stats.responses, locale)}
      />
    ),
  },
  {
    id: "shareOfResponses",
    header: t("workspace.surveys.distributions.share_of_responses"),
    size: 130,
    cell: ({ row }) => (
      <NumberCell
        distribution={row.original}
        value={formatStatsRate(shares.get(row.original.id) ?? null, locale)}
      />
    ),
  },
  {
    id: "completionRate",
    header: t("workspace.surveys.distributions.completion_rate"),
    size: 140,
    cell: ({ row }) => {
      const { opens, completionRate } = row.original.stats;
      // Nothing opened has no rate, as on the distribution's page; the API answers 0 there.
      return (
        <NumberCell
          distribution={row.original}
          value={formatStatsRate(opens > 0 ? completionRate : null, locale)}
        />
      );
    },
  },
  {
    id: "updatedAt",
    header: t("common.updated_at"),
    size: 150,
    cell: ({ row }) => (
      <TruncationTooltip className="truncate text-slate-500">
        {timeSince(row.original.updatedAt, locale)}
      </TruncationTooltip>
    ),
  },
  {
    id: "actions",
    header: () => <span className="sr-only">{t("common.actions")}</span>,
    size: 64,
    cell: ({ row }) => (
      <div className="flex w-full justify-end">
        <DistributionRowMenu workspaceId={workspaceId} distribution={row.original} canEdit={canEdit} />
      </div>
    ),
  },
];

interface DistributionsListProps {
  workspaceId: string;
  surveyId: string;
  isReadOnly: boolean;
}

/** The Distributions tab: every way the link survey is shared, the Survey link first. */
export const DistributionsList = ({
  workspaceId,
  surveyId,
  isReadOnly,
}: Readonly<DistributionsListProps>) => {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en-US";
  const [showArchived, setShowArchived] = useState(false);
  const list = useDistributionsList({ surveyId, showArchived });
  const { shares } = useDistributionResponseShares(surveyId);

  const columns = useMemo(
    () => getColumns({ t, locale, workspaceId, canEdit: !isReadOnly, shares }),
    [t, locale, workspaceId, isReadOnly, shares]
  );

  const table = useReactTable({
    data: list.distributions,
    columns,
    getRowId: (distribution) => distribution.id,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div className="space-y-3">
      <SurveyClosedNote />
      <TableToolbar
        controls={
          // The only setting here, so it sits on the page rather than behind the gear.
          <div className="flex items-center gap-2">
            <Switch id={SHOW_ARCHIVED_ID} checked={showArchived} onCheckedChange={setShowArchived} />
            <Label htmlFor={SHOW_ARCHIVED_ID} className="font-normal text-slate-500">
              {t("common.table_toolbar.show_archived")}
            </Label>
          </div>
        }
        isLoading={list.isLoading}
        actions={
          isReadOnly ? undefined : <NewDistributionMenu workspaceId={workspaceId} surveyId={surveyId} />
        }
      />
      {list.isError && list.distributions.length === 0 ? (
        <div className="flex w-full flex-col items-center justify-center gap-4 py-16 text-slate-600">
          <p>{getV3ApiErrorMessage(list.error, t("common.something_went_wrong_please_try_again"))}</p>
          <Button variant="secondary" size="sm" onClick={() => list.refetch()}>
            {t("common.try_again")}
          </Button>
        </div>
      ) : (
        <>
          <p className="text-xs text-slate-500">{t("workspace.surveys.distributions.all_time_note")}</p>
          <ListTable
            table={table}
            testId="distributions-list-table"
            isLoading={list.isPending}
            hasFilters={false}
            onClearFilters={() => setShowArchived(false)}
            onRowClick={(row) => router.push(getDistributionPath(workspaceId, surveyId, row.original.id))}
            emptyContent={
              <p className="py-16 text-center text-sm text-slate-600">
                {t("workspace.surveys.distributions.empty")}
              </p>
            }
            hasNextPage={list.hasNextPage}
            isFetchingNextPage={list.isFetchingNextPage}
            onLoadMore={() => void list.fetchNextPage()}
          />
        </>
      )}
    </div>
  );
};
