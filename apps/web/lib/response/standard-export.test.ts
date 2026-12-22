import { createInMemoryResponseFindMany } from "./__mocks__/response-find-many.mock";
import { defaultLanguageRow, readCalls, stubFindMany } from "./__mocks__/standard-export-setup";
import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test, vi } from "vitest";
import * as xlsx from "xlsx";
import { getSurvey } from "../survey/service";
import { ExportCancelledError } from "../utils/export-cancelled";
import { writeStandardExport } from "./__fixtures__/standard-file";
import { openStandardExport } from "./standard-export";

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
