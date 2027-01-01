import type { TFunction } from "i18next";
import type { TChartQuery } from "@formbricks/types/analysis";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import { getEmbeddedFieldDisplayName } from "@/modules/ee/analysis/lib/embedded-field-label-limits";
import type { TEmbeddedChartField } from "@/modules/ee/analysis/lib/field-catalog";
import {
  type ChartBuilderState,
  buildCubeQuery,
  hasIncompleteFilterRow,
  parseQueryToState,
} from "@/modules/ee/analysis/lib/query-builder";
import {
  MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH,
  RESPONSE_COLLECTED_AT_FIELD,
  type TResponseTableColumn,
  type TResponseTableQuery,
  type TResponseTableQuestion,
  type TResponseTableSort,
  isResponseTableQuery,
  isSortableColumn,
} from "@/modules/ee/analysis/lib/response-table/query";
import { getTranslatedFieldLabel } from "@/modules/ee/analysis/lib/schema-definition";

/**
 * The builder form of a Response table (ENG-8567): its columns, and the filters and date range every chart's
 * form has. Pure, so the form, the preview's drift check and the tests share it.
 */
export type TResponseTableBuilderState = Pick<
  ChartBuilderState,
  "filters" | "filterLogic" | "timeDimension"
> & {
  columns: TResponseTableColumn[];
  /** An order saved through the API. The builder has no control for it and keeps it while its column stays. */
  sort?: TResponseTableSort;
};

const toNarrowing = (query: Pick<TChartQuery, "filters" | "timeDimensions">) => {
  const { filters = [], filterLogic = "and", timeDimension = null } = parseQueryToState(query);
  return { filters, filterLogic, timeDimension };
};

/** What a new table starts with: which response a row is, before any question is picked. */
const NEW_TABLE_COLUMNS: readonly TResponseTableColumn[] = [
  { id: "column-1", type: "field", field: RESPONSE_COLLECTED_AT_FIELD },
];

export const parseResponseTableState = (query: TChartQuery | undefined): TResponseTableBuilderState => ({
  ...toNarrowing(query ?? {}),
  columns: isResponseTableQuery(query) ? query.columns : [...NEW_TABLE_COLUMNS],
  ...(isResponseTableQuery(query) && query.sort ? { sort: query.sort } : {}),
});

export const buildResponseTableQuery = ({
  columns,
  sort,
  ...narrowing
}: TResponseTableBuilderState): TResponseTableQuery => {
  const { filters, timeDimensions } = buildCubeQuery({
    ...narrowing,
    selectedMeasures: [],
    selectedDimensions: [],
  });
  const sorted = sort && columns.find(({ id }) => id === sort.columnId);
  return {
    columns,
    ...(filters ? { filters } : {}),
    ...(timeDimensions ? { timeDimensions: timeDimensions.map(withoutGranularity) } : {}),
    ...(sort && sorted && isSortableColumn(sorted) ? { sort } : {}),
  };
};

type TQueryTimeDimension = NonNullable<TChartQuery["timeDimensions"]>[number];
const withoutGranularity = ({ granularity: _granularity, ...rest }: TQueryTimeDimension) => rest;

/** A query as the form holds it, serialised so two forms that run the same query compare equal. */
export const toResponseTableQueryJson = (query: TChartQuery | undefined): string =>
  JSON.stringify(buildResponseTableQuery(parseResponseTableState(query)));

/** Whether the form can run: some column, every one named and holding an answer, no half-filled filter. */
export const isResponseTableStateComplete = ({ columns, filters }: TResponseTableBuilderState): boolean =>
  columns.length > 0 &&
  columns.every(
    (column) => column.type === "field" || (column.label.trim().length > 0 && column.questionIds.length > 0)
  ) &&
  !hasIncompleteFilterRow(filters);

// ── The Columns picker ───────────────────────────────────────────────────────

const COLUMN = "column:";
const FIELD = "field:";
const QUESTION = "question:";

/** The picker's value for a column of the table, a field not in it yet, and a question not in it yet. */
export const toColumnOption = (columnId: string): string => `${COLUMN}${columnId}`;
export const toFieldOption = (field: string): string => `${FIELD}${field}`;
export const toQuestionOption = (questionId: string): string => `${QUESTION}${questionId}`;

const nextColumnId = (taken: ReadonlySet<string>): string => {
  let number = taken.size + 1;
  while (taken.has(`column-${number}`)) number++;
  return `column-${number}`;
};

/** The columns the picker's values stand for, in their order: those kept, and a new one per addition. */
export const applyColumnSelection = (
  columns: readonly TResponseTableColumn[],
  selected: readonly string[],
  questions: readonly TResponseTableQuestion[]
): TResponseTableColumn[] => {
  const taken = new Set(columns.map(({ id }) => id));
  const add = (toColumn: (id: string) => TResponseTableColumn): TResponseTableColumn[] => {
    const id = nextColumnId(taken);
    taken.add(id);
    return [toColumn(id)];
  };
  return selected.flatMap((value) => {
    if (value.startsWith(FIELD)) {
      return add((id) => ({ id, type: "field", field: value.slice(FIELD.length) }));
    }
    if (value.startsWith(QUESTION)) {
      const question = questions.find(({ id }) => toQuestionOption(id) === value);
      if (!question) return [];
      return add((id) => ({
        id,
        type: "answer",
        answerType: question.answerType,
        questionIds: [question.id],
        label: question.label.slice(0, MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH),
      }));
    }
    return columns.filter(({ id }) => toColumnOption(id) === value);
  });
};

/** The columns with one moved a place earlier (`-1`) or later (`1`); unchanged at either end. */
export const moveColumn = (
  columns: readonly TResponseTableColumn[],
  columnId: string,
  by: -1 | 1
): TResponseTableColumn[] => {
  const from = columns.findIndex(({ id }) => id === columnId);
  const to = from + by;
  if (from < 0 || to < 0 || to >= columns.length) return [...columns];
  const moved = [...columns];
  [moved[from], moved[to]] = [moved[to], moved[from]];
  return moved;
};

/** A field's own name, which a column shows until its editor names it. */
export const getResponseTableFieldLabel = (
  field: string,
  embeddedFields: readonly TEmbeddedChartField[],
  t: TFunction
): string => {
  if (!isEmbeddedMemberName(field)) return getTranslatedFieldLabel(field, t);
  const embedded = embeddedFields.find(({ name }) => name === field);
  return embedded ? getEmbeddedFieldDisplayName(embedded) : field;
};
