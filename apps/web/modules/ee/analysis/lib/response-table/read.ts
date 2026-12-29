import { createHash } from "node:crypto";
import type { TChartQuery } from "@formbricks/types/analysis";
import { EMOTIONS_DIMENSION_ID } from "@/modules/ee/analysis/lib/schema-definition";
import { TOPIC_DIMENSION_ID } from "@/modules/ee/analysis/lib/topic-field-definitions";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import {
  RESPONSE_COLLECTED_AT_FIELD,
  type TResponseTableAnswerColumn,
  type TResponseTableAnswerType,
  type TResponseTableColumn,
  type TResponseTableQuery,
} from "./query";

/**
 * Reads a Response table in two steps (ENG-8564, ADR-0121): a page of response ids, narrowed by the table's
 * filters and date range and sorted by Cube, then every record of those responses, pivoted into one row
 * each. The filters choose responses, so they are not repeated on the second step: a response that matches
 * by its comment shows its score too. A Topic column reads its records' topics in a query of its own.
 *
 * Every query goes through the one `run` the caller passes, which is what binds them to the same dataset,
 * the same Dashboard Viewer access and the same audit trail.
 */

/** Most rows one read asks Cube for: Cube's own maximum per query. */
export const MAX_ROWS_PER_READ = 50_000;
/** Most responses whose records one read asks for. */
export const MAX_RESPONSES_PER_RECORD_READ = 500;
/** Most records whose topics one read asks for: past a few hundred, Hub's topic view slows down sharply. */
const MAX_RECORDS_PER_TOPIC_READ = 500;
/** The deepest offset a cursor may hold; only there so a forged one is refused. */
const MAX_CURSOR_OFFSET = 1_000_000;

const RECORD_ID = "FeedbackRecords.id";
const RESPONSE_ID = "FeedbackRecords.responseId";
const RESPONSES = "FeedbackRecords.uniqueResponses";
const FIELD_ID = "FeedbackRecords.fieldId";
const FIELD_LABEL = "FeedbackRecords.fieldLabel";
const FIELD_TYPE = "FeedbackRecords.fieldType";
const SORT_COLLECTED_AT = "FeedbackRecords.sortCollectedAt";
const TOPIC = TOPIC_DIMENSION_ID;
const VALUE_TEXT = "FeedbackRecords.valueText";
const VALUE_NUMBER = "FeedbackRecords.valueNumber";
const VALUE_DATE = "FeedbackRecords.valueDate";

type TCell = string | number | null;
export type TResponseTableRow = Record<string, TCell>;
/** Runs one query, in the organization's reporting zone unless told otherwise. */
type TRunQuery = (query: TChartQuery, timeZone?: "UTC") => Promise<TChartDataRow[]>;

type TOrder = [string, "asc" | "desc"][];
type TSortPlan = { measures: string[]; order: TOrder; param?: { member: string; values: string[] } };

const NEWEST_FIRST: TSortPlan = {
  measures: [SORT_COLLECTED_AT],
  order: [[SORT_COLLECTED_AT, "desc"]],
};

/** The questions a table's columns show. */
const questionIdsOf = (columns: readonly TResponseTableColumn[]): string[] => [
  ...new Set(columns.flatMap((column) => (column.type === "answer" ? column.questionIds : []))),
];

/**
 * What decides which responses are listed: the table's filters and, unless `showEmptyResponses`, that one of
 * its questions was answered. A table of fields alone has no questions, and lists every response.
 */
const chooseResponses = (
  { columns, filters = [] }: Pick<TResponseTableQuery, "columns" | "filters">,
  showEmptyResponses: boolean
): { filters: NonNullable<TResponseTableQuery["filters"]>; segments?: string[] } => {
  const questionIds = showEmptyResponses ? [] : questionIdsOf(columns);
  if (questionIds.length === 0) return { filters };
  return {
    filters: [
      ...filters,
      { member: "FeedbackRecords.tableQuestion", operator: "notEquals", values: questionIds },
    ],
    segments: ["FeedbackRecords.tableAnswered"],
  };
};

/** The Cube members made for sorting (`getResponseSortMembers` in cube.js) one sort needs, missing values last. */
const planSort = (
  { columns, sort }: Pick<TResponseTableQuery, "columns" | "sort">,
  embeddedKeys: ReadonlyMap<string, string>
): TSortPlan => {
  const column = sort && columns.find(({ id }) => id === sort.columnId);
  if (!column) return NEWEST_FIRST;
  const { direction } = sort;

  if (column.type === "answer") {
    const measure =
      direction === "asc" ? "FeedbackRecords.sortAnswerRising" : "FeedbackRecords.sortAnswerFalling";
    return {
      measures: [measure],
      order: [[measure, direction]],
      param: { member: "FeedbackRecords.sortQuestion", values: column.questionIds },
    };
  }
  if (column.field === RESPONSE_COLLECTED_AT_FIELD) {
    return { ...NEWEST_FIRST, order: [[SORT_COLLECTED_AT, direction]] };
  }
  const key = embeddedKeys.get(column.field);
  if (key === undefined) return NEWEST_FIRST;
  return {
    measures: [
      "FeedbackRecords.sortEmbeddedKind",
      "FeedbackRecords.sortEmbeddedNumber",
      "FeedbackRecords.sortEmbeddedText",
    ],
    order: [
      ["FeedbackRecords.sortEmbeddedKind", "asc"],
      ["FeedbackRecords.sortEmbeddedNumber", direction],
      ["FeedbackRecords.sortEmbeddedText", direction],
    ],
    param: { member: "FeedbackRecords.sortKey", values: [key] },
  };
};

/**
 * The first step: the ids of one page of responses. What to sort by travels as an always-true `notEquals`
 * filter, the one way a value reaches a measure's SQL as a parameter. Responses with
 * the same value come newest first, and the id breaks what is left, so they keep their order from one page
 * to the next.
 */
export const buildResponsePageQuery = (
  query: TResponseTableQuery,
  {
    offset,
    limit,
    embeddedKeys,
    showEmptyResponses = false,
  }: {
    offset: number;
    limit: number;
    embeddedKeys: ReadonlyMap<string, string>;
    showEmptyResponses?: boolean;
  }
): TChartQuery => {
  const { measures, order, param } = planSort(query, embeddedKeys);
  const sortsByTime = measures.includes(SORT_COLLECTED_AT);
  const { filters: chosen, segments } = chooseResponses(query, showEmptyResponses);
  const filters = [
    ...chosen,
    ...(param ? [{ member: param.member, operator: "notEquals", values: param.values }] : []),
  ];
  return {
    dimensions: [RESPONSE_ID],
    measures: sortsByTime ? measures : [...measures, SORT_COLLECTED_AT],
    ...(segments ? { segments } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    ...(query.timeDimensions ? { timeDimensions: query.timeDimensions } : {}),
    order: [
      ...order,
      ...(sortsByTime ? [] : ([[SORT_COLLECTED_AT, "desc"]] satisfies TOrder)),
      [RESPONSE_ID, "asc"],
    ],
    limit,
    offset,
  };
};

const VALUE_MEMBERS: Record<TResponseTableAnswerType, readonly string[]> = {
  text: [VALUE_TEXT],
  choice: [VALUE_TEXT],
  multi: [VALUE_TEXT],
  nps: [VALUE_NUMBER],
  csat: [VALUE_NUMBER],
  ces: [VALUE_NUMBER],
  rating: [VALUE_NUMBER],
  date: [VALUE_DATE],
  matrix: [FIELD_LABEL, VALUE_TEXT],
  ranking: [FIELD_LABEL, VALUE_NUMBER],
};

/** The members a column's cells are filled from. A topic is read apart (`readTopics`), of the text answers. */
const membersOf = (column: TResponseTableColumn): readonly string[] => {
  if (column.type === "answer") return VALUE_MEMBERS[column.answerType];
  return [column.field === TOPIC ? FIELD_TYPE : column.field];
};

const buildRecordsQuery = (
  columns: readonly TResponseTableColumn[],
  responseIds: readonly string[]
): TChartQuery => ({
  dimensions: [
    ...new Set([
      // Every record keeps a row of its own: Cube groups by the dimensions it is asked for.
      RECORD_ID,
      RESPONSE_ID,
      FIELD_ID,
      ...columns.flatMap(membersOf),
    ]),
  ],
  filters: [{ member: RESPONSE_ID, operator: "equals", values: [...responseIds] }],
  order: [[RECORD_ID, "asc"]],
  limit: MAX_ROWS_PER_READ,
});

/**
 * Every record of `responseIds`; a read that fills Cube's limit is split, down to one response. Read in UTC, so
 * that a time is its instant and a date answer its own day, whatever the organization's zone.
 */
const readRecords = async (
  columns: readonly TResponseTableColumn[],
  responseIds: readonly string[],
  run: TRunQuery
): Promise<TChartDataRow[]> => {
  const records = await run(buildRecordsQuery(columns, responseIds), "UTC");
  if (records.length < MAX_ROWS_PER_READ || responseIds.length === 1) return records;
  const middle = Math.ceil(responseIds.length / 2);
  return [
    ...(await readRecords(columns, responseIds.slice(0, middle), run)),
    ...(await readRecords(columns, responseIds.slice(middle), run)),
  ];
};

/**
 * `records` with the topic of each classified one. Joined onto the read above, Hub's topic view is worked
 * out again for every record of the page; asked for by record id, and for classified records only, it is
 * worked out once.
 */
const readTopics = async (records: readonly TChartDataRow[], run: TRunQuery): Promise<TChartDataRow[]> => {
  const textIds = records
    .filter((record) => record[FIELD_TYPE] === "text")
    .map((record) => String(record[RECORD_ID]));
  const topics = new Map<string, TChartDataRow[string]>();
  for (let start = 0; start < textIds.length; start += MAX_RECORDS_PER_TOPIC_READ) {
    const ids = textIds.slice(start, start + MAX_RECORDS_PER_TOPIC_READ);
    const classified = await run({
      dimensions: [RECORD_ID, TOPIC],
      filters: [
        { member: RECORD_ID, operator: "equals", values: ids },
        { member: TOPIC, operator: "set" },
      ],
      limit: MAX_RECORDS_PER_TOPIC_READ,
    });
    for (const row of classified) topics.set(String(row[RECORD_ID]), row[TOPIC]);
  }
  return records.map((record) => ({ ...record, [TOPIC]: topics.get(String(record[RECORD_ID])) ?? null }));
};

/** Whether a record answers `questionId`: under its own id, or one per option or row (`<id>__<option>`). */
const answersQuestion = (record: TChartDataRow, questionId: string): boolean => {
  const fieldId = String(record[FIELD_ID] ?? "");
  return fieldId === questionId || fieldId.startsWith(`${questionId}__`);
};

const textOf = (value: TChartDataRow[string]): string | null => {
  const text = String(value ?? "");
  return text.trim() === "" ? null : text;
};

/** One record's part of an answer cell. */
const answerValue = (record: TChartDataRow, answerType: TResponseTableAnswerType): TCell => {
  switch (answerType) {
    case "nps":
    case "csat":
    case "ces":
    case "rating": {
      const value = record[VALUE_NUMBER];
      return value === null || value === undefined ? null : Number(value);
    }
    case "date":
      return textOf(record[VALUE_DATE])?.slice(0, 10) ?? null;
    case "matrix": {
      const value = textOf(record[VALUE_TEXT]);
      const row = textOf(record[FIELD_LABEL]);
      return value && row ? `${row}: ${value}` : value;
    }
    case "ranking": {
      const item = textOf(record[FIELD_LABEL]);
      return item && `${String(record[VALUE_NUMBER])}. ${item}`;
    }
    default:
      return textOf(record[VALUE_TEXT]);
  }
};

/** One value as it is, several distinct ones joined: "Negative, Positive". */
const joinCell = (values: readonly TCell[]): TCell => {
  const distinct = [...new Set(values.filter((value) => value !== null))];
  return distinct.length > 1 ? distinct.join(", ") : (distinct[0] ?? null);
};

const answerCell = (
  { answerType, questionIds }: TResponseTableAnswerColumn,
  records: readonly TChartDataRow[]
): TCell =>
  joinCell(
    questionIds.flatMap((questionId) => {
      const answers = records.filter((record) => answersQuestion(record, questionId));
      if (answerType === "ranking") {
        answers.sort((a, b) => Number(a[VALUE_NUMBER]) - Number(b[VALUE_NUMBER]));
      }
      return answers.map((record) => answerValue(record, answerType));
    })
  );

/** The records are read in UTC, which Cube's times do not say. */
const toIsoInstant = (value: string): string => `${value}Z`;

const fieldCell = (field: string, records: readonly TChartDataRow[]): TCell => {
  const values = records.map((record) => textOf(record[field]));
  if (field === RESPONSE_COLLECTED_AT_FIELD) {
    const latest = values.filter((value) => value !== null).sort((a, b) => a.localeCompare(b));
    const last = latest.at(-1);
    return last === undefined ? null : toIsoInstant(last);
  }
  // A record's emotions arrive as one comma-separated text; the row lists each of the response's once.
  return joinCell(
    field === EMOTIONS_DIMENSION_ID ? values.flatMap((value) => value?.split(", ") ?? []) : values
  );
};

/** One row per response, in the order of `responseIds`, each cell filled from all of its records. */
export const pivotResponseRecords = (
  columns: readonly TResponseTableColumn[],
  responseIds: readonly string[],
  records: readonly TChartDataRow[]
): TResponseTableRow[] => {
  const byResponse = new Map<string, TChartDataRow[]>(responseIds.map((id) => [id, []]));
  for (const record of records) byResponse.get(String(record[RESPONSE_ID]))?.push(record);
  return [...byResponse.values()].map((own) =>
    Object.fromEntries(
      columns.map((column) => [
        column.id,
        column.type === "field" ? fieldCell(column.field, own) : answerCell(column, own),
      ])
    )
  );
};

export type TResponseTablePage = { rows: TResponseTableRow[]; rowIds: string[]; hasMore: boolean };

export const readResponseTablePage = async ({
  query,
  offset,
  limit,
  embeddedKeys,
  showEmptyResponses,
  run,
}: {
  query: TResponseTableQuery;
  offset: number;
  limit: number;
  /** The dataset's embedded-data members, to the key each reads: what a sort by one needs. */
  embeddedKeys: ReadonlyMap<string, string>;
  showEmptyResponses: boolean;
  run: TRunQuery;
}): Promise<TResponseTablePage> => {
  // One more than the page, to know whether another follows.
  const groups = await run(
    buildResponsePageQuery(query, { offset, limit: limit + 1, embeddedKeys, showEmptyResponses })
  );
  const rowIds = groups.slice(0, limit).map((row) => String(row[RESPONSE_ID]));

  const records: TChartDataRow[] = [];
  for (let start = 0; start < rowIds.length; start += MAX_RESPONSES_PER_RECORD_READ) {
    const ids = rowIds.slice(start, start + MAX_RESPONSES_PER_RECORD_READ);
    // One by one: an export batch can hold more records than a call takes arguments.
    for (const record of await readRecords(query.columns, ids, run)) records.push(record);
  }
  const showsTopic = query.columns.some((column) => column.type === "field" && column.field === TOPIC);
  return {
    rows: pivotResponseRecords(query.columns, rowIds, showsTopic ? await readTopics(records, run) : records),
    rowIds,
    hasMore: groups.length > limit,
  };
};

/** How many responses a table lists, however many are read. */
export const countResponses = async (
  query: TResponseTableQuery,
  showEmptyResponses: boolean,
  run: TRunQuery
): Promise<number> => {
  const [row] = await run({
    measures: [RESPONSES],
    ...chooseResponses(query, showEmptyResponses),
    timeDimensions: query.timeDimensions,
  });
  return Number(row?.[RESPONSES] ?? 0);
};

/** What decides which rows a table shows and in what order: a cursor is good for one such reading only. */
type TResponseTableReading = TResponseTableQuery & { showEmptyResponses: boolean };

const fingerprint = ({
  columns,
  filters = [],
  timeDimensions = [],
  sort,
  showEmptyResponses,
}: TResponseTableReading): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        filters,
        timeDimensions,
        sort?.columnId ?? null,
        sort?.direction ?? null,
        showEmptyResponses ? null : questionIdsOf(columns),
      ])
    )
    .digest("base64url")
    .slice(0, 16);

/**
 * An opaque cursor to the rows from `offset` on. Cube pages by offset, so a response that comes in between
 * two reads shifts the rows after it by one: a reader drops a row id it has already seen.
 */
export const encodeResponseTableCursor = (offset: number, reading: TResponseTableReading): string =>
  Buffer.from(JSON.stringify([offset, fingerprint(reading)]), "utf8").toString("base64url");

/** The offset a cursor stands for, or `null` for one not issued here or issued for another reading. */
export const decodeResponseTableCursor = (cursor: string, reading: TResponseTableReading): number | null => {
  let offset: unknown;
  try {
    const parts: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    offset = Array.isArray(parts) ? parts[0] : undefined;
  } catch {
    return null;
  }
  if (typeof offset !== "number" || !Number.isInteger(offset)) return null;
  if (offset < 0 || offset > MAX_CURSOR_OFFSET) return null;
  return encodeResponseTableCursor(offset, reading) === cursor ? offset : null;
};
