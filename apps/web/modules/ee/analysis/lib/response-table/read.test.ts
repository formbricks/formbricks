import { describe, expect, test, vi } from "vitest";
import type { TChartQuery } from "@formbricks/types/analysis";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import type { TResponseTableColumn, TResponseTableQuery } from "./query";
import {
  MAX_RESPONSES_PER_RECORD_READ,
  MAX_ROWS_PER_READ,
  buildResponsePageQuery,
  decodeResponseTableCursor,
  encodeResponseTableCursor,
  pivotResponseRecords,
  readResponseTablePage,
} from "./read";

// The cursor carries a real fingerprint of what it was made for.
vi.unmock("crypto");

const M = (name: string) => `FeedbackRecords.${name}`;
const REGION = M("ed_region_d3a008ef");
const embeddedKeys = new Map([[REGION, "Region"]]);

const when: TResponseTableColumn = { id: "when", type: "field", field: M("collectedAt") };
const region: TResponseTableColumn = { id: "region", type: "field", field: REGION };
const nps: TResponseTableColumn = {
  id: "nps",
  type: "answer",
  answerType: "nps",
  questionIds: ["q_nps", "q_nps_b"],
  label: "NPS",
};

/** What leaves out the responses that answer none of the questions named. */
const answers = (...ids: string[]) => ({
  member: M("tableQuestion"),
  operator: "notEquals",
  values: ids,
});

const answer = (id: string, values: Record<string, unknown>) =>
  ({ type: "answer", questionIds: [id], label: id, id, ...values }) as unknown as TResponseTableColumn;

/** A record as Cube returns it, absent members null. */
const record = (responseId: string, fieldId: string, values: TChartDataRow = {}): TChartDataRow => ({
  [M("id")]: `${responseId}-${fieldId}`,
  [M("responseId")]: responseId,
  [M("fieldId")]: fieldId,
  [M("collectedAt")]: "2026-12-01T10:00:00.000",
  ...Object.fromEntries(Object.entries(values).map(([name, value]) => [M(name), value])),
});

describe("buildResponsePageQuery", () => {
  const base: TResponseTableQuery = {
    columns: [when, nps, region],
    filters: [{ member: M("sentiment"), operator: "equals", values: ["negative"] }],
    timeDimensions: [{ dimension: M("collectedAt"), dateRange: "last 30 days" }],
  };
  const build = (sort?: TResponseTableQuery["sort"]) =>
    buildResponsePageQuery({ ...base, sort }, { offset: 50, limit: 26, embeddedKeys });

  test("reads newest first without a sort, one group per response", () => {
    expect(build()).toEqual({
      dimensions: [M("responseId")],
      measures: [M("sortCollectedAt")],
      segments: [M("tableAnswered")],
      filters: [...(base.filters ?? []), answers("q_nps", "q_nps_b")],
      timeDimensions: base.timeDimensions,
      order: [
        [M("sortCollectedAt"), "desc"],
        [M("responseId"), "asc"],
      ],
      limit: 26,
      offset: 50,
    });
  });

  test.each([
    ["asc", "sortAnswerRising"],
    ["desc", "sortAnswerFalling"],
  ] as const)("sorts a number answer %s with missing scores last", (direction, measure) => {
    const query = build({ columnId: "nps", direction });
    expect(query.measures).toEqual([M(measure), M("sortCollectedAt")]);
    expect(query.order).toEqual([
      [M(measure), direction],
      // The same score, newest first.
      [M("sortCollectedAt"), "desc"],
      [M("responseId"), "asc"],
    ]);
    expect(query.filters).toEqual([
      ...(base.filters ?? []),
      answers("q_nps", "q_nps_b"),
      { member: M("sortQuestion"), operator: "notEquals", values: ["q_nps", "q_nps_b"] },
    ]);
  });

  test("sorts embedded data as numbers first, then as text, by the key it was collected under", () => {
    const query = build({ columnId: "region", direction: "asc" });
    expect(query.order).toEqual([
      [M("sortEmbeddedKind"), "asc"],
      [M("sortEmbeddedNumber"), "asc"],
      [M("sortEmbeddedText"), "asc"],
      [M("sortCollectedAt"), "desc"],
      [M("responseId"), "asc"],
    ]);
    expect(query.filters?.at(-1)).toEqual({
      member: M("sortKey"),
      operator: "notEquals",
      values: ["Region"],
    });
  });

  test.each([
    ["when asked to", base, true],
    ["when the table shows no question", { ...base, columns: [when, region] }, false],
  ])("lists the responses without an answer %s", (_, query, showEmptyResponses) => {
    const page = buildResponsePageQuery(query, { offset: 0, limit: 26, embeddedKeys, showEmptyResponses });
    expect(page).not.toHaveProperty("segments");
    expect(page.filters).toEqual(base.filters);
  });

  test("falls back to newest first when the sorted key is gone from the dataset", () => {
    const query = buildResponsePageQuery(
      { ...base, sort: { columnId: "region", direction: "asc" } },
      { offset: 0, limit: 26, embeddedKeys: new Map() }
    );
    expect(query.measures).toEqual([M("sortCollectedAt")]);
  });
});

describe("pivotResponseRecords", () => {
  const pivot = (columns: TResponseTableColumn[], records: TChartDataRow[], ids = ["r1"]) =>
    pivotResponseRecords(columns, ids, records);

  test("fills one row per response in the page's order, whichever records matched", () => {
    const rows = pivot(
      [when, nps, answer("q_text", { answerType: "text" }), region],
      [
        record("r1", "q_text", { valueText: "Slow delivery", ed_region_d3a008ef: "North" }),
        record("r2", "q_nps_b", { valueNumber: 9 }),
        record("r1", "q_nps", { valueNumber: 3, ed_region_d3a008ef: "North" }),
      ],
      ["r2", "r1", "r3"]
    );
    expect(rows).toEqual([
      { when: "2026-12-01T10:00:00.000Z", nps: 9, q_text: null, region: null },
      { when: "2026-12-01T10:00:00.000Z", nps: 3, q_text: "Slow delivery", region: "North" },
      { when: null, nps: null, q_text: null, region: null },
    ]);
  });

  test("joins every distinct sentiment, emotion and topic of the response", () => {
    const columns: TResponseTableColumn[] = ["sentiment", "emotions", "topic"].map((name) => ({
      id: name,
      type: "field",
      field: M(name),
    }));
    expect(
      pivot(columns, [
        record("r1", "a", { sentiment: "negative", emotions: "anger, sadness", topic: "Pricing" }),
        record("r1", "b", { sentiment: "positive", emotions: "joy, anger", topic: "Booking" }),
        record("r1", "c", { sentiment: "negative", topic: "Pricing" }),
      ])
    ).toEqual([
      { sentiment: "negative, positive", emotions: "anger, sadness, joy", topic: "Pricing, Booking" },
    ]);
  });

  test("joins two answers to the column's questions, in the column's order", () => {
    expect(
      pivot([nps], [record("r1", "q_nps_b", { valueNumber: 9 }), record("r1", "q_nps", { valueNumber: 7 })])
    ).toEqual([{ nps: "7, 9" }]);
  });

  test("joins a multi-select's options, a matrix's rows and a ranking in its order", () => {
    const columns = [
      answer("features", { answerType: "multi" }),
      answer("grid", { answerType: "matrix" }),
      answer("rank", { answerType: "ranking" }),
    ];
    expect(
      pivot(columns, [
        record("r1", "features__a", { valueText: "Charts" }),
        record("r1", "features__b", { valueText: "Surveys" }),
        record("r1", "grid__r1", { valueText: "Good", fieldLabel: "Speed" }),
        record("r1", "grid__r2", { valueText: "Bad", fieldLabel: "Price" }),
        record("r1", "rank__x", { valueNumber: 2, fieldLabel: "Hotel" }),
        record("r1", "rank__y", { valueNumber: 1, fieldLabel: "Flight" }),
        record("r1", "ranking_other__y", { valueNumber: 1, fieldLabel: "Not this question" }),
      ])
    ).toEqual([
      { features: "Charts, Surveys", grid: "Speed: Good, Price: Bad", rank: "1. Flight, 2. Hotel" },
    ]);
  });

  test("shows a date answer as its day", () => {
    expect(
      pivot(
        [answer("due", { answerType: "date" })],
        [record("r1", "due", { valueDate: "2026-12-24T00:00:00.000" })]
      )
    ).toEqual([{ due: "2026-12-24" }]);
  });

  test("keeps a 0 score and leaves out blank text", () => {
    expect(
      pivot(
        [nps, answer("q_text", { answerType: "text" })],
        [record("r1", "q_nps", { valueNumber: 0 }), record("r1", "q_text", { valueText: "  " })]
      )
    ).toEqual([{ nps: 0, q_text: null }]);
  });
});

describe("readResponseTablePage", () => {
  const query: TResponseTableQuery = {
    columns: [nps],
    filters: [{ member: M("topic"), operator: "equals", values: ["Pricing"] }],
  };
  const idRows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ [M("responseId")]: `r${index}` }));

  test("reads a page of ids, then every record of those responses and no others", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(idRows(3))
      .mockResolvedValueOnce([
        record("r0", "q_nps", { valueNumber: 1 }),
        record("r1", "q_nps", { valueNumber: 2 }),
      ]);

    const page = await readResponseTablePage({
      query,
      offset: 4,
      limit: 2,
      embeddedKeys,
      showEmptyResponses: true,
      run,
    });

    expect(page).toEqual({ rows: [{ nps: 1 }, { nps: 2 }], rowIds: ["r0", "r1"], hasMore: true });
    const [[ids, idsZone], [records, recordsZone]] = run.mock.calls as [TChartQuery, string?][];
    // The date range is cut in the organization's zone; the records' times are read as instants.
    expect([idsZone, recordsZone]).toEqual([undefined, "UTC"]);
    expect(ids).toMatchObject({ limit: 3, offset: 4, filters: query.filters });
    // The table's own filters are not repeated: a matching response shows its whole row.
    expect(records.filters).toEqual([{ member: M("responseId"), operator: "equals", values: ["r0", "r1"] }]);
    expect(records.timeDimensions).toBeUndefined();
  });

  test("reads topics apart, by record id and for text answers alone", async () => {
    const topicQuery: TResponseTableQuery = {
      columns: [
        { id: "topic", type: "field", field: M("topic") },
        { id: "nps", type: "answer", answerType: "nps", questionIds: ["q"], label: "NPS" },
      ],
    };
    const records = [
      {
        [M("id")]: "score",
        [M("responseId")]: "r0",
        [M("fieldId")]: "q",
        [M("fieldType")]: "nps",
        [M("valueNumber")]: 9,
      },
      { [M("id")]: "text1", [M("responseId")]: "r0", [M("fieldId")]: "a", [M("fieldType")]: "text" },
      { [M("id")]: "text2", [M("responseId")]: "r0", [M("fieldId")]: "b", [M("fieldType")]: "text" },
      { [M("id")]: "text3", [M("responseId")]: "r1", [M("fieldId")]: "a", [M("fieldType")]: "text" },
    ];
    const run = vi
      .fn()
      .mockResolvedValueOnce(idRows(2))
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce([
        { [M("id")]: "text1", [M("topic")]: "Pricing" },
        { [M("id")]: "text2", [M("topic")]: "Booking" },
      ]);

    const { rows } = await readResponseTablePage({
      query: topicQuery,
      offset: 0,
      limit: 25,
      embeddedKeys: new Map(),
      showEmptyResponses: false,
      run,
    });

    expect(rows).toEqual([
      { topic: "Pricing, Booking", nps: 9 },
      { topic: null, nps: null },
    ]);
    const calls = run.mock.calls as [TChartQuery][];
    expect(calls[1][0].dimensions).not.toContain(M("topic"));
    expect(calls[2][0]).toMatchObject({
      dimensions: [M("id"), M("topic")],
      filters: [
        { member: M("id"), operator: "equals", values: ["text1", "text2", "text3"] },
        { member: M("topic"), operator: "set" },
      ],
    });
  });

  test("asks for no records when nothing matches", async () => {
    const run = vi.fn().mockResolvedValueOnce([]);
    expect(
      await readResponseTablePage({
        query,
        offset: 0,
        limit: 25,
        embeddedKeys,
        showEmptyResponses: false,
        run,
      })
    ).toEqual({
      rows: [],
      rowIds: [],
      hasMore: false,
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("reads only the members its columns need", async () => {
    const run = vi.fn().mockResolvedValueOnce(idRows(1)).mockResolvedValueOnce([]);
    await readResponseTablePage({
      query: { columns: [region, { id: "s", type: "field", field: M("sentiment") }] },
      offset: 0,
      limit: 25,
      embeddedKeys,
      showEmptyResponses: false,
      run,
    });
    expect(run.mock.calls[1][0].dimensions).toEqual([
      M("id"),
      M("responseId"),
      M("fieldId"),
      REGION,
      M("sentiment"),
    ]);
  });

  test("reads the records of a long page in parts", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce(idRows(MAX_RESPONSES_PER_RECORD_READ + 1))
      .mockResolvedValue([]);
    await readResponseTablePage({
      query,
      offset: 0,
      limit: MAX_RESPONSES_PER_RECORD_READ + 1,
      embeddedKeys,
      showEmptyResponses: false,
      run,
    });
    expect(run).toHaveBeenCalledTimes(3);
    expect(run.mock.calls[2][0].filters[0].values).toEqual([`r${MAX_RESPONSES_PER_RECORD_READ}`]);
  });

  test("halves a part whose records fill Cube's row limit, so none is cut off", async () => {
    const full = Array.from({ length: MAX_ROWS_PER_READ }, (_, index) => record("r0", `f${index}`));
    const run = vi
      .fn()
      .mockResolvedValueOnce(idRows(2))
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([record("r0", "q_nps", { valueNumber: 1 })])
      .mockResolvedValueOnce([record("r1", "q_nps", { valueNumber: 2 })]);
    const page = await readResponseTablePage({
      query,
      offset: 0,
      limit: 2,
      embeddedKeys,
      showEmptyResponses: false,
      run,
    });
    expect(page.rows).toEqual([{ nps: 1 }, { nps: 2 }]);
  });
});

describe("the cursor", () => {
  const filters = [{ member: "FeedbackRecords.sentiment", operator: "equals", values: ["negative"] }];
  const timeDimensions = [{ dimension: "FeedbackRecords.collectedAt", dateRange: "This month" }];
  const sort = { columnId: "nps", direction: "asc" } as const;
  const reading = { columns: [when, nps], filters, timeDimensions, sort, showEmptyResponses: false };

  test("gives back the offset for the reading it was made for", () => {
    const unsorted = { columns: [when], showEmptyResponses: true };
    expect(decodeResponseTableCursor(encodeResponseTableCursor(25, reading), reading)).toBe(25);
    expect(decodeResponseTableCursor(encodeResponseTableCursor(50, unsorted), unsorted)).toBe(50);
  });

  test.each([
    ["another direction", { ...reading, sort: { ...sort, direction: "desc" as const } }],
    ["no sort", { ...reading, sort: undefined }],
    ["other filters", { ...reading, filters: [{ ...filters[0], values: ["positive"] }] }],
    ["another date range", { ...reading, timeDimensions: [{ ...timeDimensions[0], dateRange: "Today" }] }],
    ["the responses without an answer too", { ...reading, showEmptyResponses: true }],
    ["other questions", { ...reading, columns: [when, { ...nps, questionIds: ["q_nps"] }] }],
  ])("is refused for %s", (_, other) => {
    expect(decodeResponseTableCursor(encodeResponseTableCursor(25, reading), other)).toBeNull();
  });

  test("is refused when it was not made here", () => {
    const cursor = encodeResponseTableCursor(25, reading);
    for (const bad of ["", "x", "!!", Buffer.from("[]").toString("base64url"), `${cursor}=`]) {
      expect(decodeResponseTableCursor(bad, reading)).toBeNull();
    }
    const [, print] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as [number, string];
    for (const bad of [-1, 1.5, "25", 1e9]) {
      const forged = Buffer.from(JSON.stringify([bad, print]), "utf8").toString("base64url");
      expect(decodeResponseTableCursor(forged, reading)).toBeNull();
    }
  });
});
