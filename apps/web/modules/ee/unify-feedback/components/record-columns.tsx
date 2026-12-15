"use client";

import { type ColumnDef } from "@tanstack/react-table";
import { TFunction } from "i18next";
import Link from "next/link";
import { formatDateTimeForDisplay } from "@/lib/utils/datetime";
import type { FeedbackRecordData } from "@/modules/hub/types";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import { FieldTypeIcon } from "../lib/field-type-icons";
import { formatFieldType, formatSourceType } from "../lib/utils";
import { RecordValueCell } from "./record-value-cell";

// A short month keeps the date and time readable in the column; the tooltip carries the long form.
const COMPACT_DATE_TIME: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

export const getRecordColumns = ({
  t,
  locale,
  workspaceId,
  contactIdByUserId,
  canDeleteRecords,
  onOpenRecord,
}: {
  t: TFunction;
  locale: string;
  workspaceId: string;
  contactIdByUserId: Record<string, string>;
  canDeleteRecords: boolean;
  onOpenRecord: (recordId: string) => void;
}): ColumnDef<FeedbackRecordData>[] => {
  const dataColumns: ColumnDef<FeedbackRecordData>[] = [
    {
      id: "collectedAt",
      header: t("workspace.unify.collected_at"),
      size: 225,
      cell: ({ row }) => {
        const date = new Date(row.original.collected_at);
        return (
          <span className="truncate text-slate-500" title={formatDateTimeForDisplay(date, locale)}>
            {formatDateTimeForDisplay(date, locale, COMPACT_DATE_TIME)}
          </span>
        );
      },
    },
    {
      id: "sourceType",
      header: t("workspace.unify.source_type"),
      size: 180,
      cell: ({ row }) => (
        <Badge
          text={formatSourceType(row.original.source_type, t)}
          type="gray"
          size="tiny"
          className="inline-block max-w-40 truncate align-middle"
        />
      ),
    },
    {
      id: "sourceName",
      header: t("workspace.unify.source_name"),
      size: 150,
      cell: ({ row }) => {
        const record = row.original;
        const isFormbricksSurveySource =
          (record.source_type === "formbricks" || record.source_type === "formbricks_survey") &&
          !!record.source_id;
        return isFormbricksSurveySource ? (
          <Link
            href={`/workspaces/${workspaceId}/surveys/${record.source_id}/summary`}
            className="block min-w-0 truncate text-slate-700 underline underline-offset-2 hover:text-slate-900">
            {record.source_name ?? "—"}
          </Link>
        ) : (
          <span className="block min-w-0 truncate" title={record.source_name ?? undefined}>
            {record.source_name ?? "—"}
          </span>
        );
      },
    },
    {
      id: "fieldLabel",
      header: t("workspace.unify.field_label"),
      size: 200,
      cell: ({ row }) => (
        // The row's keyboard entry point: opens the record like a click on the row does.
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => onOpenRecord(row.original.id)}
          className="block h-auto max-w-full min-w-0 truncate p-0 text-left font-medium text-slate-900 hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden">
          {row.original.field_label ?? row.original.field_id}
        </Button>
      ),
    },
    {
      id: "fieldType",
      header: t("workspace.unify.field_type"),
      size: 110,
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-slate-600">
          <FieldTypeIcon fieldType={row.original.field_type} className="size-3.5" />
          {formatFieldType(row.original.field_type)}
        </span>
      ),
    },
    {
      id: "value",
      header: t("workspace.unify.value"),
      size: 180,
      cell: ({ row }) => <RecordValueCell record={row.original} locale={locale} />,
    },
    {
      id: "userId",
      header: t("workspace.unify.user_identifier"),
      size: 100,
      cell: ({ row }) => {
        const record = row.original;
        const contactId = record.user_id ? contactIdByUserId[record.user_id] : undefined;
        return record.user_id && contactId ? (
          <Link
            href={`/workspaces/${workspaceId}/contacts/${contactId}`}
            title={record.user_id}
            className="block min-w-0 truncate text-slate-700 underline underline-offset-2 hover:text-slate-900">
            {record.user_id}
          </Link>
        ) : (
          <span className="block min-w-0 truncate text-slate-500" title={record.user_id ?? undefined}>
            {record.user_id ?? "—"}
          </span>
        );
      },
    },
  ];
  if (!canDeleteRecords) return dataColumns;
  return [
    {
      id: "select",
      size: 44,
      header: ({ table }) => (
        <Checkbox
          aria-label={t("common.select_all")}
          checked={
            table.getIsAllPageRowsSelected() || (table.getIsSomePageRowsSelected() ? "indeterminate" : false)
          }
          onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked === true)}
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          aria-label={row.original.field_label ?? row.original.field_id}
          checked={row.getIsSelected()}
          onCheckedChange={(checked) => row.toggleSelected(checked === true)}
        />
      ),
    },
    ...dataColumns,
  ];
};
