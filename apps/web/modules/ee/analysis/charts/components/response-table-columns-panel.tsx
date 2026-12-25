"use client";

import { LayersIcon, MessageSquareTextIcon, TagIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DatasetFieldsGate } from "@/modules/ee/analysis/charts/components/dataset-fields-gate";
import { ResponseTableColumnEditor } from "@/modules/ee/analysis/charts/components/response-table-column-editor";
import type { TDatasetBuilderFields } from "@/modules/ee/analysis/charts/hooks/use-dataset-chart-fields";
import {
  applyColumnSelection,
  getResponseTableFieldLabel,
  moveColumn,
  toColumnOption,
  toFieldOption,
  toQuestionOption,
} from "@/modules/ee/analysis/charts/lib/response-table-builder";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import {
  MAX_RESPONSE_TABLE_COLUMNS,
  RESPONSE_TABLE_FIELDS,
  type TResponseTableColumn,
} from "@/modules/ee/analysis/lib/response-table/query";
import { TOPIC_DIMENSION_ID } from "@/modules/ee/analysis/lib/topic-field-definitions";
import { FormDescription } from "@/modules/ui/components/form";
import { Label } from "@/modules/ui/components/label";
import { MultiSelect } from "@/modules/ui/components/multi-select";

interface ResponseTableColumnsPanelProps {
  datasetFields: TDatasetBuilderFields;
  columns: TResponseTableColumn[];
  onColumnsChange: (columns: TResponseTableColumn[]) => void;
}

/** What each row of a Response table shows, in the order picked (ENG-8567). It takes the place of Measures. */
export function ResponseTableColumnsPanel({
  datasetFields,
  columns,
  onColumnsChange,
}: Readonly<ResponseTableColumnsPanelProps>) {
  const { t } = useTranslation();
  const { responseTableQuestions: questions, embeddedFields, topicFields } = datasetFields;
  const usedFields = new Set(columns.flatMap((column) => (column.type === "field" ? [column.field] : [])));
  const usedQuestions = new Set(
    columns.flatMap((column) => (column.type === "answer" ? column.questionIds : []))
  );

  const chosen = columns.map((column, index) => {
    const label =
      column.label ??
      (column.type === "field" ? getResponseTableFieldLabel(column.field, embeddedFields, t) : "");
    return {
      value: toColumnOption(column.id),
      label,
      badgeAction: (
        <ResponseTableColumnEditor
          column={column}
          shownName={label}
          questions={questions}
          isFirst={index === 0}
          isLast={index === columns.length - 1}
          onSave={(saved) =>
            onColumnsChange(columns.map((candidate) => (candidate.id === saved.id ? saved : candidate)))
          }
          onMove={(by) => onColumnsChange(moveColumn(columns, column.id, by))}
        />
      ),
    };
  });

  const answers = questions
    .filter(({ id }) => !usedQuestions.has(id))
    .map((question) => ({
      value: toQuestionOption(question.id),
      label: question.label,
      description: question.surveyNames.join(", "),
      group: t("workspace.analysis.charts.response_table_answers"),
      groupIcon: <MessageSquareTextIcon className="size-3" />,
    }));
  const embedded = embeddedFields
    .filter(({ name }) => !usedFields.has(name))
    .map(({ name }) => ({
      value: toFieldOption(name),
      label: getResponseTableFieldLabel(name, embeddedFields, t),
      group: t("workspace.analysis.charts.embedded_data"),
      groupIcon: <TagIcon className="size-3" />,
    }));
  // Without topics in the dataset there is no Topic to show, as under Group by.
  const hasTopics = topicFields.length > 0;
  const fields = RESPONSE_TABLE_FIELDS.filter(
    (field) => !usedFields.has(field) && (hasTopics || field !== TOPIC_DIMENSION_ID)
  ).map((field) => ({
    value: toFieldOption(field),
    label: getResponseTableFieldLabel(field, embeddedFields, t),
    group: t("workspace.analysis.charts.dimensions"),
    groupIcon: <LayersIcon className="size-3" />,
  }));

  const needsDatasetFields = columns.some(
    (column) => column.type === "answer" || isEmbeddedMemberName(column.field)
  );

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="space-y-1">
        <Label className="text-sm">{t("workspace.analysis.charts.response_table_columns")}</Label>
        <FormDescription>{t("workspace.analysis.charts.response_table_columns_help")}</FormDescription>
      </div>
      <DatasetFieldsGate status={datasetFields} isNeeded={needsDatasetFields}>
        <MultiSelect
          label={t("workspace.analysis.charts.response_table_columns")}
          options={[...chosen, ...answers, ...embedded, ...fields]}
          value={chosen.map(({ value }) => value)}
          onChange={(selected) => onColumnsChange(applyColumnSelection(columns, selected, questions))}
          placeholder={t("workspace.analysis.charts.response_table_columns_placeholder")}
          maxSelected={MAX_RESPONSE_TABLE_COLUMNS}
        />
      </DatasetFieldsGate>
      {columns.length >= MAX_RESPONSE_TABLE_COLUMNS && (
        <output className="block text-xs text-slate-500">
          {t("workspace.analysis.charts.response_table_columns_limit", { count: MAX_RESPONSE_TABLE_COLUMNS })}
        </output>
      )}
    </div>
  );
}
