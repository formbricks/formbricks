import type { TCubeFilter, TTimeDimension } from "@formbricks/types/analysis";
import { isEmbeddedMemberName } from "@/modules/ee/analysis/lib/embedded-data-fields";
import { EMOTIONS_DIMENSION_ID, SENTIMENT_DIMENSION_ID } from "@/modules/ee/analysis/lib/schema-definition";
import { TOPIC_DIMENSION_ID } from "@/modules/ee/analysis/lib/topic-field-definitions";

/**
 * A Response table's own query (ENG-8564, ADR-0119): the one chart type whose stored and public query is not
 * the Cube query. It names columns and a sort; its `filters` and `timeDimensions` keep the Cube format, so
 * dashboard filters, the dashboard date range and Dashboard Viewer access apply as on every other chart.
 *
 * Pure, so the validator, the reader and the builder share it.
 */

/** The most columns a table has. */
export const MAX_RESPONSE_TABLE_COLUMNS = 15;
/** The most questions one answer column covers. */
export const MAX_RESPONSE_TABLE_QUESTIONS = 25;
/** The longest column id and column label. */
export const MAX_RESPONSE_TABLE_COLUMN_ID_LENGTH = 64;
export const MAX_RESPONSE_TABLE_COLUMN_LABEL_LENGTH = 255;
/** The rows one page holds. */
export const RESPONSE_TABLE_PAGE_SIZE = 25;
/** Longest question id a column may name. */
export const MAX_RESPONSE_TABLE_QUESTION_ID_LENGTH = 255;
/** Longest page cursor a read takes; one made here is about 45 characters. */
export const MAX_RESPONSE_TABLE_CURSOR_LENGTH = 512;

export const RESPONSE_COLLECTED_AT_FIELD = "FeedbackRecords.collectedAt";

/** The fields of a response a column may show besides its answers and embedded data. */
export const RESPONSE_TABLE_FIELDS = [
  RESPONSE_COLLECTED_AT_FIELD,
  SENTIMENT_DIMENSION_ID,
  EMOTIONS_DIMENSION_ID,
  TOPIC_DIMENSION_ID,
] as const;

/** The kinds of answer a column can hold. A column's questions all have the same one. */
export const RESPONSE_TABLE_ANSWER_TYPES = [
  "text",
  "nps",
  "csat",
  "ces",
  "rating",
  "date",
  "choice",
  "multi",
  "matrix",
  "ranking",
] as const;
export type TResponseTableAnswerType = (typeof RESPONSE_TABLE_ANSWER_TYPES)[number];

const NUMBER_ANSWER_TYPES: ReadonlySet<TResponseTableAnswerType> = new Set(["nps", "csat", "ces", "rating"]);

/** A question of the dataset an answer column may name, with the surveys that ask it. */
export type TResponseTableQuestion = {
  id: string;
  label: string;
  answerType: TResponseTableAnswerType;
  surveyNames: string[];
};

type TColumnBase = {
  /** Names the column in the rows and in a sort; unique in its table. */
  id: string;
};

export type TResponseTableFieldColumn = TColumnBase & {
  type: "field";
  /** One of `RESPONSE_TABLE_FIELDS`, or an embedded-data field of the dataset. */
  field: string;
  /** The editor's name for the column; the field's own when absent. */
  label?: string;
};

export type TResponseTableAnswerColumn = TColumnBase & {
  type: "answer";
  answerType: TResponseTableAnswerType;
  questionIds: string[];
  /** Required: the questions may word it differently, so the editor names the column. */
  label: string;
};

export type TResponseTableColumn = TResponseTableFieldColumn | TResponseTableAnswerColumn;

export type TSortDirection = "asc" | "desc";
export type TResponseTableSort = { columnId: string; direction: TSortDirection };

export type TResponseTableQuery = {
  columns: TResponseTableColumn[];
  filters?: TCubeFilter[];
  timeDimensions?: TTimeDimension[];
  /** Newest first when absent. */
  sort?: TResponseTableSort;
};

/** What a column's cells hold. */
export type TResponseTableCellType = "time" | "date" | "number" | "text";

export const isNumberAnswerType = (answerType: TResponseTableAnswerType): boolean =>
  NUMBER_ANSWER_TYPES.has(answerType);

export const getColumnCellType = (column: TResponseTableColumn): TResponseTableCellType => {
  if (column.type === "field") return column.field === RESPONSE_COLLECTED_AT_FIELD ? "time" : "text";
  if (column.answerType === "date") return "date";
  return isNumberAnswerType(column.answerType) ? "number" : "text";
};

/**
 * Whether a table can be sorted by a column: Collected at, number answers and embedded data. The others
 * hold prose, or several values of one response, which have no order.
 */
export const isSortableColumn = (column: TResponseTableColumn): boolean =>
  column.type === "field"
    ? column.field === RESPONSE_COLLECTED_AT_FIELD || isEmbeddedMemberName(column.field)
    : isNumberAnswerType(column.answerType);

/** Whether a stored or sent chart query is a Response table's, read defensively: it is JSON. */
export const isResponseTableQuery = (query: unknown): query is TResponseTableQuery =>
  typeof query === "object" && query !== null && Array.isArray((query as { columns?: unknown }).columns);
