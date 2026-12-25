import type { TChartQuery } from "@formbricks/types/analysis";
import { NULL_BYTE_REASON, hasNullByte } from "@/lib/utils/postgres-text";
import {
  type TChartQueryIssue,
  type TLegacyDateRanges,
  validateChartQuery,
} from "@/modules/ee/analysis/lib/chart-query-validator";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import {
  type TDatasetChartFields,
  TOPICS_UNAVAILABLE_REASONS,
  createChartFieldLookup,
} from "@/modules/ee/analysis/lib/field-catalog";
import { isTopicDimensionId } from "@/modules/ee/analysis/lib/topic-field-definitions";
import {
  MAX_RESPONSE_TABLE_COLUMNS,
  MAX_RESPONSE_TABLE_COLUMN_ID_LENGTH,
  MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH,
  MAX_RESPONSE_TABLE_QUESTIONS,
  MAX_RESPONSE_TABLE_QUESTION_ID_LENGTH,
  RESPONSE_TABLE_ANSWER_TYPES,
  RESPONSE_TABLE_FIELDS,
  type TResponseTableColumn,
  type TResponseTableQuery,
  type TResponseTableSort,
  isSortableColumn,
} from "./query";

/**
 * The validator of a Response table's query (ENG-8564, ADR-0119): its columns and sort are checked here,
 * its filters and date range by the chart query validator, in the Cube format they share. Like that one it
 * is pure, returns every problem named by its path and never echoes a value it refuses.
 */

export type TResponseTableValidation =
  | { ok: true; query: TResponseTableQuery }
  | { ok: false; issues: TChartQueryIssue[] };

const QUERY_KEYS: ReadonlySet<string> = new Set(["columns", "filters", "timeDimensions", "sort"]);
const FIELD_COLUMN_KEYS: ReadonlySet<string> = new Set(["id", "type", "field", "label"]);
const ANSWER_COLUMN_KEYS: ReadonlySet<string> = new Set(["id", "type", "answerType", "questionIds", "label"]);
/** Starts with a letter or digit, so no id is a name every JavaScript object already has. */
const COLUMN_ID = new RegExp(`^[A-Za-z0-9][A-Za-z0-9_-]{0,${MAX_RESPONSE_TABLE_COLUMN_ID_LENGTH - 1}}$`);
const ANSWER_TYPES: ReadonlySet<unknown> = new Set(RESPONSE_TABLE_ANSWER_TYPES);
const PLAIN_FIELDS: ReadonlySet<string> = new Set(RESPONSE_TABLE_FIELDS);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const unknownKeys = (
  entry: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string
): TChartQueryIssue[] =>
  Object.keys(entry)
    .filter((key) => !allowed.has(key))
    .map((key) => ({
      name: `${path}.${key}`,
      reason: `Unsupported field '${key}'.`,
      code: "unsupported_field" as const,
    }));

const checkLabel = (value: unknown, path: string, required: boolean): TChartQueryIssue[] => {
  if (value === undefined && !required) return [];
  const length = typeof value === "string" ? value.trim().length : 0;
  if (length > 0 && hasNullByte(value as string)) {
    return [{ name: `${path}.label`, reason: `The name ${NULL_BYTE_REASON}.` }];
  }
  if (length >= 1 && length <= MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH) return [];
  return [
    {
      name: `${path}.label`,
      reason: `Must be a name of 1 to ${MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH} characters.`,
    },
  ];
};

const checkField = (
  value: unknown,
  path: string,
  dataset: TDatasetChartFields | undefined
): TChartQueryIssue[] => {
  const known =
    typeof value === "string" &&
    (PLAIN_FIELDS.has(value) ||
      (isEmbeddedMemberName(value) && createChartFieldLookup(dataset)(value) !== undefined));
  if (!known) {
    return [
      {
        name: path,
        reason: `Must be one of ${RESPONSE_TABLE_FIELDS.join(", ")}, or an embedded-data field of the dataset.`,
        code: "invalid_reference",
      },
    ];
  }
  if (isTopicDimensionId(value) && dataset?.topics && dataset.topics.status !== "active") {
    return [
      { name: path, reason: TOPICS_UNAVAILABLE_REASONS[dataset.topics.status], code: "invalid_reference" },
    ];
  }
  return [];
};

const checkQuestionIds = (
  value: unknown,
  answerType: unknown,
  path: string,
  dataset: TDatasetChartFields | undefined
): TChartQueryIssue[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_RESPONSE_TABLE_QUESTIONS ||
    value.some(
      (id) =>
        typeof id !== "string" ||
        id.length === 0 ||
        id.length > MAX_RESPONSE_TABLE_QUESTION_ID_LENGTH ||
        hasNullByte(id)
    ) ||
    new Set(value).size !== value.length
  ) {
    return [{ name: path, reason: `Must be 1 to ${MAX_RESPONSE_TABLE_QUESTIONS} different question ids.` }];
  }
  if (!dataset?.responseTableQuestions || !ANSWER_TYPES.has(answerType)) return [];

  const questions = new Map(dataset.responseTableQuestions.map((question) => [question.id, question]));
  return (value as string[]).flatMap((id, index): TChartQueryIssue[] => {
    const question = questions.get(id);
    if (question?.answerType === answerType) return [];
    return [
      {
        name: `${path}[${index}]`,
        reason: question
          ? `A column's questions all have the column's answer type: this one is '${question.answerType}', the column is '${String(answerType)}'.`
          : "Not a question of this dataset a column can show (responseTableQuestions of GET /api/v3/charts/fields).",
        code: "invalid_reference",
      },
    ];
  });
};

const checkColumn = (
  column: unknown,
  path: string,
  dataset: TDatasetChartFields | undefined
): TChartQueryIssue[] => {
  if (!isRecord(column) || (column.type !== "field" && column.type !== "answer")) {
    return [{ name: path, reason: "Must be a column with the type 'field' or 'answer'." }];
  }
  const idIssues: TChartQueryIssue[] =
    typeof column.id === "string" && COLUMN_ID.test(column.id)
      ? []
      : [
          {
            name: `${path}.id`,
            reason: `Must be 1 to ${MAX_RESPONSE_TABLE_COLUMN_ID_LENGTH} letters, digits, '-' or '_', starting with a letter or digit.`,
          },
        ];

  if (column.type === "field") {
    return [
      ...unknownKeys(column, FIELD_COLUMN_KEYS, path),
      ...idIssues,
      ...checkField(column.field, `${path}.field`, dataset),
      ...checkLabel(column.label, path, false),
    ];
  }
  return [
    ...unknownKeys(column, ANSWER_COLUMN_KEYS, path),
    ...idIssues,
    ...(ANSWER_TYPES.has(column.answerType)
      ? []
      : [
          {
            name: `${path}.answerType`,
            reason: `Must be one of: ${RESPONSE_TABLE_ANSWER_TYPES.join(", ")}.`,
          },
        ]),
    ...checkQuestionIds(column.questionIds, column.answerType, `${path}.questionIds`, dataset),
    ...checkLabel(column.label, path, true),
  ];
};

const checkColumns = (
  value: unknown,
  path: string,
  dataset: TDatasetChartFields | undefined
): TChartQueryIssue[] => {
  if (!Array.isArray(value) || value.length === 0) {
    return [{ name: path, reason: "A Response table needs at least one column." }];
  }
  if (value.length > MAX_RESPONSE_TABLE_COLUMNS) {
    return [
      {
        name: path,
        reason: `At most ${MAX_RESPONSE_TABLE_COLUMNS} columns are allowed.`,
        code: "limit_exceeded",
      },
    ];
  }
  const issues = value.flatMap((column, index) => checkColumn(column, `${path}[${index}]`, dataset));
  const seen = new Set<unknown>();
  value.forEach((column, index) => {
    const id = isRecord(column) ? column.id : undefined;
    if (id !== undefined && seen.has(id)) {
      issues.push({ name: `${path}[${index}].id`, reason: "Another column already has this id." });
    }
    seen.add(id);
  });
  return issues;
};

/** The columns as they are stored: known keys only, labels trimmed. Called once they are checked. */
const toStoredColumn = (column: TResponseTableColumn): TResponseTableColumn =>
  column.type === "field"
    ? {
        id: column.id,
        type: "field",
        field: column.field,
        ...(column.label === undefined ? {} : { label: column.label.trim() }),
      }
    : {
        id: column.id,
        type: "answer",
        answerType: column.answerType,
        questionIds: [...column.questionIds],
        label: column.label.trim(),
      };

/** Whether a table with `columns` can be sorted this way: a stored sort, or one a person asks for. */
export const checkResponseTableSort = (
  value: unknown,
  columns: readonly TResponseTableColumn[],
  path: string
): { ok: true; sort: TResponseTableSort } | { ok: false; issues: TChartQueryIssue[] } => {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "columnId" && key !== "direction")) {
    return { ok: false, issues: [{ name: path, reason: "Must be an object with columnId and direction." }] };
  }
  const { columnId, direction } = value;
  const column = columns.find(({ id }) => id === columnId);
  const issues: TChartQueryIssue[] = [];
  if (!column) {
    issues.push({
      name: `${path}.columnId`,
      reason: "Not a column of this table.",
      code: "invalid_reference",
    });
  } else if (!isSortableColumn(column)) {
    issues.push({
      name: `${path}.columnId`,
      reason:
        "A table can only be sorted by Collected at, a number answer or embedded data, and this column is none of them.",
      code: "invalid_reference",
    });
  }
  if (direction !== "asc" && direction !== "desc") {
    issues.push({ name: `${path}.direction`, reason: "Must be 'asc' or 'desc'." });
  }
  if (!column || issues.length > 0) return { ok: false, issues };
  return { ok: true, sort: { columnId: column.id, direction: direction as TResponseTableSort["direction"] } };
};

/**
 * A table's filters and date range as a Cube query of its own, for the code that reads those of any chart:
 * the filter checks, the picks' budgets, a dashboard filter's value list.
 */
export const toFilterOnlyChartQuery = (
  query: Pick<TResponseTableQuery, "filters" | "timeDimensions">
): TChartQuery => ({
  measures: ["FeedbackRecords.count"],
  ...(query.filters === undefined ? {} : { filters: query.filters }),
  ...(query.timeDimensions === undefined ? {} : { timeDimensions: query.timeDimensions }),
});

const groupingIssues = (timeDimensions: unknown, path: string): TChartQueryIssue[] =>
  (Array.isArray(timeDimensions) ? timeDimensions : []).flatMap((entry, index) =>
    isRecord(entry) && entry.granularity !== undefined
      ? [
          {
            name: `${path}[${index}].granularity`,
            reason: "A Response table shows one row per response, so it has no time grouping.",
            code: "unsupported_field" as const,
          },
        ]
      : []
  );

export const validateResponseTableQuery = (
  input: unknown,
  {
    path = "query",
    legacyDateRanges = false,
    dataset,
  }: { path?: string; legacyDateRanges?: TLegacyDateRanges; dataset?: TDatasetChartFields } = {}
): TResponseTableValidation => {
  if (!isRecord(input)) {
    return { ok: false, issues: [{ name: path, reason: "Must be a Response table query object." }] };
  }

  const issues = [
    ...unknownKeys(input, QUERY_KEYS, path),
    ...checkColumns(input.columns, `${path}.columns`, dataset),
    ...groupingIssues(input.timeDimensions, `${path}.timeDimensions`),
  ];
  const narrowed = validateChartQuery(toFilterOnlyChartQuery(input), {
    path,
    legacyDateRanges,
    dataset,
    timeBuckets: false,
  });
  if (!narrowed.ok) issues.push(...narrowed.issues);
  if (issues.length > 0 || !narrowed.ok) return { ok: false, issues };

  const columns = (input.columns as TResponseTableColumn[]).map(toStoredColumn);
  const sort =
    input.sort === undefined ? undefined : checkResponseTableSort(input.sort, columns, `${path}.sort`);
  if (sort && !sort.ok) return { ok: false, issues: sort.issues };

  const { filters, timeDimensions } = narrowed.query;
  return {
    ok: true,
    query: {
      columns,
      ...(filters ? { filters } : {}),
      ...(timeDimensions ? { timeDimensions } : {}),
      ...(sort ? { sort: sort.sort } : {}),
    },
  };
};
