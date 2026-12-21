import {
  createInMemoryResponseCount,
  createInMemoryResponseFindFirst,
  createInMemoryResponseFindMany,
} from "./__mocks__/response-find-many.mock";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import * as xlsx from "xlsx";
import type { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getOrganizationIdFromWorkspaceId } from "@/modules/survey/lib/organization";
import { getOrganization } from "../organization/service";
import { getSurvey } from "../survey/service";
import { ExportCancelledError } from "../utils/export-cancelled";
import { writeStandardExport } from "./__fixtures__/standard-file";
import { openStandardExport } from "./standard-export";

/**
 * Pins the Standard export end to end: `openStandardExport` with the real header assembly and row
 * builder, written by the real CSV/XLSX stream writers. Only the database and the survey/organization lookups are stubbed, so a
 * change to any header, the encoding, the line endings or the sheet name fails here.
 *
 * The later export work (Analysis export, recoding) must leave this file byte-identical; these
 * assertions are the safety net for that.
 */

vi.mock("@/lib/utils/validate", () => ({ validateInputs: vi.fn() }));

vi.mock("@formbricks/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../survey/service", () => ({ getSurvey: vi.fn() }));

vi.mock("../organization/service", () => ({ getOrganization: vi.fn() }));

vi.mock("@/modules/survey/lib/organization", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn(() => Promise.resolve("org-123")),
}));

vi.mock("@/modules/survey/lib/survey", () => ({
  getOrganizationBilling: vi.fn(() => Promise.resolve({ limits: {} })),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsQuotasEnabled: vi.fn(() => Promise.resolve(false)),
}));

const language = (code: string, isDefault: boolean) => ({
  default: isDefault,
  enabled: true,
  language: {
    id: `lang-${code}`,
    code,
    alias: null,
    workspaceId: "ws-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  },
});

const buildSurvey = (): TSurvey => {
  const survey = {
    id: "survey-123",
    name: "Standard Export Survey",
    workspaceId: "ws-1",
    type: "link",
    isVerifyEmailEnabled: false,
    languages: [language("en", true), language("ar", false)],
    questions: [],
    hiddenFields: { enabled: false, fieldIds: [] },
    blocks: [
      {
        id: "block-1",
        name: "Block 1",
        elements: [
          {
            id: "q-text",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "Your name", ar: "اسمك" },
            required: false,
          },
          {
            id: "q-single",
            type: TSurveyElementTypeEnum.MultipleChoiceSingle,
            headline: { default: "Favourite colour" },
            required: false,
            shuffleOption: "none",
            choices: [
              { id: "red", label: { default: "Red", ar: "أحمر" } },
              { id: "blue", label: { default: "Blue", ar: "أزرق" } },
            ],
          },
          {
            id: "q-multi",
            type: TSurveyElementTypeEnum.MultipleChoiceMulti,
            headline: { default: "Fruits" },
            required: false,
            shuffleOption: "none",
            choices: [
              { id: "apple", label: { default: "Apple", ar: "تفاح" } },
              { id: "pear", label: { default: "Pear", ar: "كمثرى" } },
            ],
          },
          {
            id: "q-rank",
            type: TSurveyElementTypeEnum.Ranking,
            headline: { default: "Rank these" },
            required: false,
            shuffleOption: "none",
            choices: [
              { id: "first", label: { default: "First", ar: "الأول" } },
              { id: "second", label: { default: "Second", ar: "الثاني" } },
            ],
          },
          {
            id: "q-matrix",
            type: TSurveyElementTypeEnum.Matrix,
            headline: { default: "Rate us" },
            required: false,
            shuffleOption: "none",
            rows: [
              { id: "speed", label: { default: "Speed", ar: "السرعة" } },
              { id: "quality", label: { default: "Quality", ar: "الجودة" } },
            ],
            columns: [
              { id: "good", label: { default: "Good", ar: "جيد" } },
              { id: "great", label: { default: "Great", ar: "ممتاز" } },
            ],
          },
        ],
      },
    ],
  };
  return { ...survey, embeddedFields: embeddedFieldsFromLegacyInput(survey) } as unknown as TSurvey;
};

const baseRow = {
  surveyId: "survey-123",
  updatedAt: new Date("2026-03-01T10:00:00.000Z"),
  finished: true,
  endingId: null,
  meta: {},
  ttc: {},
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  displayId: null,
  contact: null,
  tags: [],
  quotaLinks: [],
};

const defaultLanguageRow = {
  ...baseRow,
  id: "response-en",
  createdAt: new Date("2026-03-01T10:00:00.000Z"),
  language: "default",
  data: {
    "q-text": "Alice",
    "q-single": "Red",
    "q-multi": ["Apple", "Pear"],
    "q-rank": ["Second", "First"],
    "q-matrix": { Speed: "Good", Quality: "Great" },
  },
};

const arabicRow = {
  ...baseRow,
  id: "response-ar",
  createdAt: new Date("2026-03-01T09:00:00.000Z"),
  language: "ar",
  data: {
    "q-text": "ليلى",
    "q-single": "أزرق",
    "q-multi": ["تفاح"],
    "q-rank": ["الثاني", "الأول"],
    "q-matrix": { السرعة: "جيد", الجودة: "ممتاز" },
  },
};

/** The file as the route sends it: CSV as text, Excel as base64 (which `parseSheet` reads back). */
const download = async (format: "csv" | "xlsx") => {
  const bytes = await writeStandardExport(await openStandardExport({ surveyId: "survey-123" }), format);
  return { fileContents: bytes.toString(format === "csv" ? "utf8" : "base64") };
};

const parseSheet = (base64: string) => {
  const wb = xlsx.read(Buffer.from(base64, "base64"), { type: "buffer" });
  return {
    sheetNames: wb.SheetNames,
    rows: xlsx.utils.sheet_to_json<string[]>(wb.Sheets["Response Data"], {
      header: 1,
      defval: "",
      raw: false,
    }),
  };
};

type TFindManyArgs = Prisma.ResponseFindManyArgs;
const findManyMock = mockedPrisma(prisma).response.findMany;
type TFindManyImplementation = Parameters<typeof findManyMock.mockImplementation>[0];

/** The query for responses dated ahead of now (ids only), which `openStandardExport` makes before any read. */
const isAheadQuery = (args: TFindManyArgs) => Object.keys(args.select ?? {}).join() === "id";

/** The pass over the contact attributes: ids, creation times and attributes, nothing else. */
const isKeyPass = (args: TFindManyArgs) =>
  Object.keys(args.select ?? {})
    .sort()
    .join() === "contactAttributes,createdAt,id";

/** `prisma.response.findMany`: the responses dated ahead of now are `ahead`; every other read goes to `readRows`. */
const stubFindMany = (readRows: TFindManyImplementation, ahead: { id: string }[] = []) =>
  findManyMock.mockImplementation((args) => (isAheadQuery(args) ? Promise.resolve(ahead) : readRows(args)));

/** The reads of the responses themselves: not the query for the ones dated ahead. */
const readCalls = () =>
  vi.mocked(prisma.response.findMany).mock.calls.filter(([args]) => !isAheadQuery(args as TFindManyArgs));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSurvey).mockResolvedValue(buildSurvey());
  vi.mocked(getOrganization).mockResolvedValue({ displayTimeZone: "UTC" } as never);
  stubFindMany(() => Promise.resolve([defaultLanguageRow, arabicRow]));
  vi.mocked(prisma.response.count).mockResolvedValue(2);
  // The newest response dated no later than now: the bound of the read, later than anything the fixtures hold.
  mockedPrisma(prisma).response.findFirst.mockResolvedValue({ createdAt: new Date("2026-04-01") });
});

describe("Standard export file shape", () => {
  test("CSV has no byte-order mark, uses LF line endings and quotes every header", async () => {
    const { fileContents } = await download("csv");

    expect(fileContents.charCodeAt(0)).not.toBe(0xfeff);
    expect(fileContents.startsWith('"No.","Response ID","Timestamp","Finished","Survey ID",')).toBe(true);
    expect(fileContents).not.toContain("\r");
    // header + two responses, no trailing newline
    expect(fileContents.split("\n")).toHaveLength(3);
    expect(fileContents.endsWith("\n")).toBe(false);
  });

  test("XLSX is a single sheet named Response Data", async () => {
    const { fileContents } = await download("xlsx");

    expect(parseSheet(fileContents).sheetNames).toEqual(["Response Data"]);
  });

  test("CSV and XLSX carry the same header row", async () => {
    const csvHeader = (await download("csv")).fileContents.split("\n")[0];
    const xlsxHeader = parseSheet((await download("xlsx")).fileContents).rows[0];

    expect(csvHeader).toBe(xlsxHeader.map((h) => `"${h}"`).join(","));
  });
});

describe("Standard export headers", () => {
  test("the header row is the fixed columns, the metadata columns, then the question columns", async () => {
    const header = parseSheet((await download("xlsx")).fileContents).rows[0];

    expect(header.slice(0, 8)).toEqual([
      "No.",
      "Response ID",
      "Timestamp",
      "Finished",
      "Survey ID",
      "Formbricks ID (internal)",
      "User ID",
      "Tags",
    ]);
    // `N. headline`, plus `- Option ID` for single, multi and ranking, plus one column per matrix row.
    // This survey has no variables, hidden fields or person attributes, so these are the tail.
    expect(header.slice(header.indexOf("1. Your name"))).toEqual([
      "1. Your name",
      "2. Favourite colour",
      "2. Favourite colour - Option ID",
      "3. Fruits",
      "3. Fruits - Option ID",
      "4. Rank these",
      "4. Rank these - Option ID",
      "5. Rate us - Speed",
      "5. Rate us - Quality",
    ]);
  });
});

describe("Standard export cells", () => {
  test("single, multi and ranking questions write the stored text and the comma-separated Option IDs", async () => {
    const [header, ...rows] = parseSheet((await download("xlsx")).fileContents).rows;
    const cell = (rowIndex: number, column: string) => rows[rowIndex][header.indexOf(column)];

    // Rows follow the query order: newest first.
    expect(cell(0, "Response ID")).toBe("response-en");
    expect(cell(0, "2. Favourite colour")).toBe("Red");
    expect(cell(0, "2. Favourite colour - Option ID")).toBe("red");
    expect(cell(0, "3. Fruits - Option ID")).toBe("apple, pear");
    expect(cell(0, "4. Rank these - Option ID")).toBe("second, first");

    expect(cell(1, "Response ID")).toBe("response-ar");
    expect(cell(1, "2. Favourite colour")).toBe("أزرق");
    expect(cell(1, "2. Favourite colour - Option ID")).toBe("blue");
    expect(cell(1, "3. Fruits - Option ID")).toBe("apple");
    expect(cell(1, "4. Rank these - Option ID")).toBe("second, first");
  });
});

describe("Standard export matrix", () => {
  test("a matrix answered in the default language fills every row column", async () => {
    const [header, ...rows] = parseSheet((await download("xlsx")).fileContents).rows;

    expect(rows[0][header.indexOf("5. Rate us - Speed")]).toBe("Good");
    expect(rows[0][header.indexOf("5. Rate us - Quality")]).toBe("Great");
  });

  test("a matrix answered in Arabic fills every row column, under the default-language header", async () => {
    const [header, ...rows] = parseSheet((await download("xlsx")).fileContents).rows;

    expect(rows[1][header.indexOf("5. Rate us - Speed")]).toBe("جيد");
    expect(rows[1][header.indexOf("5. Rate us - Quality")]).toBe("ممتاز");
  });

  test("a matrix answered in Arabic exports its values in the CSV too", async () => {
    const lines = (await download("csv")).fileContents.split("\n");

    expect(lines[2].endsWith('"جيد","ممتاز"')).toBe(true);
  });
});

describe("openStandardExport", () => {
  const readRows = async (exported: Awaited<ReturnType<typeof openStandardExport>>) => {
    const rows: Record<string, string | number>[] = [];
    for await (const batch of exported.rows()) rows.push(...batch);
    return rows;
  };

  /** `count` responses, newest first, read the way Prisma pages them (the key pass 5,000 a query, the rows 1,000). */
  const manyResponses = (count: number) => {
    const all = Array.from({ length: count }, (_, i) => ({
      ...defaultLanguageRow,
      id: `response-${String(i).padStart(5, "0")}`,
      createdAt: new Date(Date.UTC(2026, 2, 1) - i * 1000),
      contactAttributes: i === count - 1 ? { plan: "pro" } : {},
    }));
    vi.mocked(prisma.response.count).mockResolvedValue(count);
    stubFindMany(createInMemoryResponseFindMany(all));
    return all;
  };

  test("reports the response count and the header row before it reads a single row", async () => {
    const exported = await openStandardExport({ surveyId: "survey-123" });

    expect(exported.responseCount).toBe(2);
    expect(exported.headers.slice(0, 3)).toEqual(["No.", "Response ID", "Timestamp"]);
    // The pass over the contact attributes reads; the rows come only when asked for.
    expect(readCalls()).toHaveLength(1);
    expect(readCalls()[0][0]).toMatchObject({
      select: { id: true, createdAt: true, contactAttributes: true },
    });
  });

  test("a contact attribute of any response, however far down, is a person column", async () => {
    manyResponses(1500);

    const exported = await openStandardExport({ surveyId: "survey-123" });

    expect(exported.headers).toContain("person.plan");
  });

  test("with the person columns switched off, the pass over the contact attributes is skipped", async () => {
    const exported = await openStandardExport({ surveyId: "survey-123", excludedColumns: ["person"] });

    expect(readCalls()).toHaveLength(0);
    expect(exported.headers.some((header) => header.startsWith("person."))).toBe(false);
  });

  test("rows number the responses across batches, 1 to N, each response once", async () => {
    manyResponses(2300);

    const exported = await openStandardExport({ surveyId: "survey-123" });
    const batchSizes: number[] = [];
    const rows: Record<string, string | number>[] = [];
    for await (const batch of exported.rows()) {
      batchSizes.push(batch.length);
      rows.push(...batch);
    }

    expect(batchSizes).toEqual([1000, 1000, 300]);
    expect(rows.map((row) => row["No."])).toEqual(Array.from({ length: 2300 }, (_, i) => i + 1));
    expect(new Set(rows.map((row) => row["Response ID"])).size).toBe(2300);
    expect(rows.at(-1)?.["person.plan"]).toBe("pro");
  });

  test("an export with no responses has its header row and no rows", async () => {
    vi.mocked(prisma.response.count).mockResolvedValue(0);
    stubFindMany(() => Promise.resolve([]));

    const exported = await openStandardExport({ surveyId: "survey-123" });

    expect(await readRows(exported)).toEqual([]);
    const csv = (await writeStandardExport(exported, "csv")).toString("utf8");
    expect(csv).toBe(exported.headers.map((header) => `"${header}"`).join(","));
  });

  test("a request that is aborted stops the read before the next query", async () => {
    manyResponses(2300);
    const controller = new AbortController();
    const exported = await openStandardExport({ surveyId: "survey-123", signal: controller.signal });
    vi.mocked(prisma.response.findMany).mockClear();

    const batches = exported.rows();
    await batches.next();
    expect(vi.mocked(prisma.response.findMany)).toHaveBeenCalledTimes(1);
    controller.abort();

    await expect(batches.next()).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.findMany)).toHaveBeenCalledTimes(1);
  });

  test("a request that is already aborted stops before the first query", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(getSurvey)).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.response.findMany)).not.toHaveBeenCalled();
  });
});

describe("openStandardExport: one set of responses, and what it refuses", () => {
  /** A response as the database holds it: `defaultLanguageRow`, with its own id and creation time. */
  const row = (id: string, createdAt: string) => ({
    ...defaultLanguageRow,
    id,
    createdAt: new Date(createdAt),
  });
  type Row = ReturnType<typeof row>;

  /** `count` responses dated one second apart from `from` on, newest last. */
  const dated = (prefix: string, count: number, from: string) =>
    Array.from({ length: count }, (_, i) =>
      row(`${prefix}-${String(i).padStart(4, "0")}`, new Date(Date.parse(from) + i * 1000).toISOString())
    );

  /** The database holds `rows`: the count, the newest-response lookup and every read answer from them. */
  const holding = (rows: Row[]) => {
    mockedPrisma(prisma).response.findMany.mockImplementation(createInMemoryResponseFindMany(rows));
    mockedPrisma(prisma).response.findFirst.mockImplementation(createInMemoryResponseFindFirst(rows));
    mockedPrisma(prisma).response.count.mockImplementation(createInMemoryResponseCount(rows));
  };

  /**
   * Opens and reads the whole export over `before`; the moment the count is asked for, the database comes to
   * hold `after`, as when responses are created while an export runs. Returns what each pass read: the
   * count, the pass over the contact attributes, the rows.
   */
  const openAndRead = async ({
    before,
    after = before,
    filterCriteria,
  }: {
    before: Row[];
    after?: Row[];
    filterCriteria?: Parameters<typeof openStandardExport>[0]["filterCriteria"];
  }) => {
    holding(before);
    mockedPrisma(prisma).response.count.mockImplementation(async (args) => {
      holding(after);
      return createInMemoryResponseCount(after)(args);
    });

    const exported = await openStandardExport({ surveyId: "survey-123", filterCriteria });
    const rowIds: string[] = [];
    for await (const batch of exported.rows()) rowIds.push(...batch.map((r) => String(r["Response ID"])));

    const { calls, results } = vi.mocked(prisma.response.findMany).mock;
    const keyPassIds: string[] = [];
    for (const [i, [args]] of calls.entries()) {
      if (!isKeyPass(args as TFindManyArgs)) continue;
      keyPassIds.push(...((await results[i].value) as Row[]).map(({ id }) => id));
    }
    return { counted: exported.responseCount, keyPassIds: keyPassIds.sort(), rowIds: rowIds.sort() };
  };

  /** What `openAndRead` returns when every pass read exactly `ids`: the file, its header row and its count are of one set of responses. */
  const everyPassReading = (ids: string[]) => ({
    counted: ids.length,
    keyPassIds: [...ids].sort(),
    rowIds: [...ids].sort(),
  });

  test("every pass reads the set fixed when the export opened: up to the newest response dated no later than now", async () => {
    const before = [row("old", "2026-05-01T00:00:00.000Z"), row("newest", "2026-06-01T12:00:00.000Z")];
    // A response created after the export opened: dated past the newest one there was.
    const read = await openAndRead({
      before,
      after: [...before, row("created-meanwhile", "2026-06-02T00:00:00.000Z")],
    });

    expect(read).toEqual(everyPassReading(["old", "newest"]));
  });

  test("a response dated in the future is kept by its id: it is in every pass, and nothing created meanwhile is", async () => {
    const before = [
      row("up-to-now", "2026-06-01T00:00:00.000Z"),
      row("dated-ahead", "2100-01-01T00:00:00.000Z"),
    ];
    const after = [
      ...before,
      row("created-meanwhile", "2026-06-02T00:00:00.000Z"),
      row("created-meanwhile-dated-ahead", "2100-02-01T00:00:00.000Z"),
    ];

    expect(await openAndRead({ before, after })).toEqual(everyPassReading(["up-to-now", "dated-ahead"]));
  });

  test("exactly as many dated ahead as are kept are still kept by their ids", async () => {
    const before = [
      row("up-to-now", "2026-06-01T00:00:00.000Z"),
      ...dated("ahead", 1000, "2100-01-01T00:00:00.000Z"),
    ];
    const after = [...before, row("created-meanwhile", "2100-06-01T00:00:00.000Z")];

    const read = await openAndRead({ before, after });

    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(1);
    expect(read).toEqual(everyPassReading(before.map(({ id }) => id)));
  });

  test("more responses dated ahead than are kept: the bound is the newest of all, as the clock cannot tell them apart", async () => {
    const before = [
      row("up-to-now", "2026-04-01T00:00:00.000Z"),
      ...dated("ahead", 1500, "2100-01-01T00:00:00.000Z"),
    ];
    // Created meanwhile: one dated before the newest response there was (let in, the limit of this fallback)
    // and one dated after it (kept out).
    const after = [
      ...before,
      row("inside-the-bound", "2100-01-01T00:00:00.500Z"),
      row("after-newest", "2100-07-01T00:00:00.000Z"),
    ];

    const read = await openAndRead({ before, after });

    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(2);
    expect(read.rowIds).toContain("inside-the-bound");
    expect(read.rowIds).not.toContain("after-newest");
    expect(read.keyPassIds).toEqual(read.rowIds);
    expect(read.counted).toBe(read.rowIds.length);
    // The query for what is dated ahead is capped: it never reads more than one past what is kept.
    const { calls, results } = vi.mocked(prisma.response.findMany).mock;
    const aheadAt = calls.findIndex(([args]) => isAheadQuery(args as TFindManyArgs));
    expect((await results[aheadAt].value) as unknown[]).toHaveLength(1001);
  });

  test("more dated ahead than are kept, under a filter: the bound is the newest match of the filter, not of all", async () => {
    const before = [
      row("up-to-now", "2026-04-01T00:00:00.000Z"),
      ...dated("ahead", 1500, "2100-01-01T00:00:00.000Z"),
    ];
    // The filter ends just past the 1,200th response dated ahead (00:20:00); one created meanwhile falls
    // between that one and the end date, so only a bound taken among the filter's matches keeps it out.
    const max = new Date("2100-01-01T00:20:00.700Z");
    const after = [...before, row("created-meanwhile", "2100-01-01T00:20:00.500Z")];

    const read = await openAndRead({ before, after, filterCriteria: { createdAt: { max } } });

    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(2);
    expect(read.counted).toBe(1202);
    expect(read.rowIds).not.toContain("created-meanwhile");
    expect(read.keyPassIds).toEqual(read.rowIds);
  });

  test("no matching response: nothing is read, whatever arrives next", async () => {
    const read = await openAndRead({
      before: [],
      after: [row("created-meanwhile", "2026-06-02T00:00:00.000Z")],
    });

    expect(read).toEqual(everyPassReading([]));
    // The key pass ran, and found nothing: the empty list above is its answer.
    expect(
      vi.mocked(prisma.response.findMany).mock.calls.some(([args]) => isKeyPass(args as TFindManyArgs))
    ).toBe(true);
  });

  test("a filter's own dates still apply: the bound is the newest match inside them, and the end date does not widen it", async () => {
    const inside = [
      row("inside-old", "2025-12-01T00:00:00.000Z"),
      row("inside-newest", "2025-12-20T00:00:00.000Z"),
    ];
    const outside = [
      row("below-start", "2025-01-01T00:00:00.000Z"),
      row("above-end", "2026-02-01T00:00:00.000Z"),
    ];
    const createdAt = {
      min: new Date("2025-06-01T00:00:00.000Z"),
      max: new Date("2026-01-01T00:00:00.000Z"),
    };

    const read = await openAndRead({
      before: [...inside, ...outside],
      // Created meanwhile, inside the filter's dates but after the newest match there was.
      after: [...inside, ...outside, row("created-meanwhile", "2025-12-25T00:00:00.000Z")],
      filterCriteria: { createdAt },
    });

    expect(read).toEqual(everyPassReading(["inside-old", "inside-newest"]));
  });

  describe("the pass over the contact attributes, past its first batch", () => {
    const keyPassCalls = () =>
      vi.mocked(prisma.response.findMany).mock.calls.filter(([args]) => isKeyPass(args as TFindManyArgs));

    /** One more response than a batch of the pass reads; the oldest, read last, carries the only attribute. */
    const pastOneBatch = () => {
      const rows = dated("response", 5001, "2026-01-01T00:00:00.000Z");
      rows[0] = { ...rows[0], contactAttributes: { plan: "pro" } };
      return rows;
    };

    test("a second batch is read after the first, from where it ended, and its attributes are columns", async () => {
      const findMany = createInMemoryResponseFindMany(pastOneBatch());
      mockedPrisma(prisma).response.findMany.mockImplementation(async (args) => {
        // A pass that does not move on from its first batch would read it for ever: fail it instead.
        if (isKeyPass(args) && keyPassCalls().length > 3) throw new Error("the pass does not advance");
        return findMany(args);
      });

      const exported = await openStandardExport({ surveyId: "survey-123" });

      expect(keyPassCalls()).toHaveLength(2);
      expect(exported.headers).toContain("person.plan");
    });

    test("an abort after the first batch stops the pass before the second is read", async () => {
      const controller = new AbortController();
      holding(pastOneBatch());
      const findMany = createInMemoryResponseFindMany(pastOneBatch());
      mockedPrisma(prisma).response.findMany.mockImplementation(async (args) => {
        const batch = await findMany(args);
        if (isKeyPass(args)) controller.abort();
        return batch;
      });

      await expect(
        openStandardExport({ surveyId: "survey-123", signal: controller.signal })
      ).rejects.toBeInstanceOf(ExportCancelledError);
      expect(keyPassCalls()).toHaveLength(1);
    });
  });

  describe("when the rows differ from the count", () => {
    const readAll = async (exported: Awaited<ReturnType<typeof openStandardExport>>) => {
      for await (const batch of exported.rows()) void batch;
    };

    test("a warning says so, with the counts and no response data", async () => {
      // Two responses are there to be read; the count was taken when three matched.
      vi.mocked(prisma.response.count).mockResolvedValue(3);

      await readAll(await openStandardExport({ surveyId: "survey-123" }));

      expect(vi.mocked(logger.warn)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(logger.warn).mock.calls[0][0]).toEqual({
        component: "export",
        surveyId: "survey-123",
        responseCount: 3,
        written: 2,
      });
    });

    test("no warning when the rows are the ones counted", async () => {
      await readAll(await openStandardExport({ surveyId: "survey-123" }));

      expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
    });

    test("no warning when the export is cancelled part of the way", async () => {
      const controller = new AbortController();
      vi.mocked(prisma.response.count).mockResolvedValue(3);
      const exported = await openStandardExport({ surveyId: "survey-123", signal: controller.signal });
      controller.abort();

      await expect(readAll(exported)).rejects.toBeInstanceOf(ExportCancelledError);
      expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();
    });
  });

  test("more responses than the file can hold is refused on the count, before the attributes are read", async () => {
    vi.mocked(prisma.response.count).mockResolvedValue(11);

    await expect(openStandardExport({ surveyId: "survey-123", maxResponses: 10 })).rejects.toMatchObject({
      name: "StandardExportTooLargeError",
      responseCount: 11,
      maxResponses: 10,
    });
    expect(readCalls()).toHaveLength(0);
    // Only the query for the responses dated ahead ran, before the count.
    expect(vi.mocked(prisma.response.findMany)).toHaveBeenCalledTimes(1);
  });

  test("exactly the most the file can hold is not refused", async () => {
    vi.mocked(prisma.response.count).mockResolvedValue(10);

    await expect(openStandardExport({ surveyId: "survey-123", maxResponses: 10 })).resolves.toBeDefined();
  });

  test("with the person columns off, a hidden field named person.* still reads the attributes it could be mistaken for", async () => {
    const survey = buildSurvey();
    const hiddenFields = { enabled: true, fieldIds: ["person.plan"] };
    const withHidden = {
      ...survey,
      hiddenFields,
      embeddedFields: embeddedFieldsFromLegacyInput({ ...survey, hiddenFields }),
    } as unknown as TSurvey;
    vi.mocked(getSurvey).mockResolvedValue(withHidden);

    stubFindMany(() =>
      Promise.resolve([
        { ...defaultLanguageRow, contactAttributes: { plan: "pro" }, data: { "person.plan": "gold" } },
      ])
    );

    const exported = await openStandardExport({ surveyId: "survey-123", excludedColumns: ["person"] });

    // The attributes are read, and the hidden field's label is told apart from the column `plan` would be.
    expect(readCalls()).toHaveLength(1);
    expect(exported.headers).toContain("person.plan (person.plan)");
    expect(exported.headers).not.toContain("person.plan");
    const rows: Record<string, string | number>[] = [];
    for await (const batch of exported.rows()) rows.push(...batch);
    expect(rows[0]["person.plan (person.plan)"]).toBe("gold");
  });

  test("an abort while the survey is read stops it before any other query", async () => {
    const controller = new AbortController();
    vi.mocked(getSurvey).mockImplementation(() => {
      controller.abort();
      return Promise.resolve(buildSurvey());
    });

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.findMany)).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.response.count)).not.toHaveBeenCalled();
  });

  const abortOnBoundaryRead = (controller: AbortController) => {
    mockedPrisma(prisma).response.findFirst.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ createdAt: new Date("2026-04-01") });
    });
  };

  test("an abort while the boundary queries run, with nothing dated ahead, stops it before the organization is looked up", async () => {
    const controller = new AbortController();
    abortOnBoundaryRead(controller);

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(getOrganizationIdFromWorkspaceId)).not.toHaveBeenCalled();
  });

  test("an abort while the boundary queries run stops it before the fallback bound is read", async () => {
    const controller = new AbortController();
    stubFindMany(
      () => Promise.resolve([defaultLanguageRow]),
      Array.from({ length: 1001 }, (_, i) => ({ id: `ahead-${i}` }))
    );
    abortOnBoundaryRead(controller);

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.findFirst)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.response.count)).not.toHaveBeenCalled();
  });

  test("an abort while the organization is looked up stops it before the count", async () => {
    const controller = new AbortController();
    vi.mocked(getOrganizationIdFromWorkspaceId).mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve("org-123");
    });

    await expect(
      openStandardExport({ surveyId: "survey-123", signal: controller.signal })
    ).rejects.toBeInstanceOf(ExportCancelledError);
    expect(vi.mocked(prisma.response.count)).not.toHaveBeenCalled();
    expect(vi.mocked(getOrganization)).not.toHaveBeenCalled();
  });
});
