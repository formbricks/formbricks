import { parse } from "csv-parse/sync";
import { describe, expect, test, vi } from "vitest";
import * as xlsx from "xlsx";
import { convertToCsv } from "@/lib/utils/file-conversion";
import { inBatches, readStream, standardFile } from "./__fixtures__/standard-file";
import { standardCsvStream, standardXlsxStream } from "./standard-export-files";

vi.mock("server-only", () => ({}));

const headers = ["No.", "Response ID", "Answer", "Score"];
const rows = [
  { "No.": 1, "Response ID": "r1", Answer: "plain", Score: 5 },
  { "No.": 2, "Response ID": "r2", Answer: 'says "hi", then\nleaves', Score: 0 },
  { "No.": 3, "Response ID": "r3", Answer: '=HYPERLINK("http://x")', Score: 7 },
  { "No.": 4, "Response ID": "r4", Answer: "", Score: 1 },
];

describe("standardCsvStream", () => {
  test("is byte for byte what the in-memory converter wrote", async () => {
    const stream = (await standardFile("csv", headers, rows, 2)).toString("utf8");
    expect(stream).toBe(await convertToCsv(headers, rows));
  });

  test("the batch size does not change a byte", async () => {
    const whole = await standardFile("csv", headers, rows);
    for (const size of [1, 2, 3]) expect(await standardFile("csv", headers, rows, size)).toEqual(whole);
  });

  test("quotes every text cell, leaves numbers bare, LF between rows and no ending after the last", async () => {
    const text = (await standardFile("csv", headers, rows)).toString("utf8");
    expect(text.startsWith('"No.","Response ID","Answer","Score"\n1,"r1","plain",5\n')).toBe(true);
    expect(text.endsWith("\n")).toBe(false);
    expect(text).not.toContain("\r");
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
  });

  test("a formula in an answer is defanged, and the file parses back to the rows", async () => {
    const text = (await standardFile("csv", headers, rows)).toString("utf8");
    const parsed = parse<Record<string, string>>(text, { columns: true, cast: false });
    expect(parsed).toHaveLength(4);
    expect(parsed[1].Answer).toBe('says "hi", then\nleaves');
    expect(parsed[2].Answer.startsWith("=")).toBe(false);
    expect(parsed[2].Answer).toContain("HYPERLINK");
  });

  test("a missing cell is blank", async () => {
    const text = (await standardFile("csv", ["a", "b"], [{ a: "x" }])).toString("utf8");
    expect(text).toBe('"a","b"\n"x",');
  });

  test("with no rows the file is the header row alone", async () => {
    expect((await standardFile("csv", headers, [])).toString("utf8")).toBe(
      '"No.","Response ID","Answer","Score"'
    );
  });

  test("is pulled, not pushed: a batch is read only when the reader wants it", async () => {
    const read: number[] = [];
    async function* batches() {
      for (let i = 0; i < 100; i++) {
        read.push(i);
        yield [{ "No.": i, "Response ID": "x".repeat(10_000), Answer: "", Score: 0 }];
      }
    }
    const stream = standardCsvStream(headers, batches());
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The stream's own buffer (16 KiB) holds a couple of batches, not the dataset.
    expect(read.length).toBeLessThanOrEqual(5);
    stream.destroy();
  });

  test("an error while reading the batches fails the stream with it", async () => {
    async function* broken() {
      yield [rows[0]];
      throw new Error("database went away");
    }
    await expect(readStream(standardCsvStream(headers, broken()))).rejects.toThrow("database went away");
  });
});

describe("standardXlsxStream", () => {
  const sheetOf = (bytes: Buffer) => {
    const book = xlsx.read(bytes, { type: "buffer" });
    return { names: book.SheetNames, sheet: book.Sheets[book.SheetNames[0]] };
  };

  test("is one sheet named Response Data with the header row and every row", async () => {
    const { names, sheet } = sheetOf(await standardFile("xlsx", headers, rows, 3));
    expect(names).toEqual(["Response Data"]);
    expect(xlsx.utils.sheet_to_json(sheet, { header: 1, defval: "" })).toEqual([
      headers,
      [1, "r1", "plain", 5],
      [2, "r2", 'says "hi", then\nleaves', 0],
      [3, "r3", '=HYPERLINK("http://x")', 7],
      [4, "r4", "", 1],
    ]);
  });

  test("a formula-like answer is text, written verbatim and never evaluated", async () => {
    const { sheet } = sheetOf(await standardFile("xlsx", headers, rows));
    const cell = sheet.C4 as xlsx.CellObject;
    expect(cell.t).toBe("s");
    expect(cell.v).toBe('=HYPERLINK("http://x")');
    expect(cell.f).toBeUndefined();
  });

  test("numbers are numbers", async () => {
    const { sheet } = sheetOf(await standardFile("xlsx", headers, rows));
    expect((sheet.A2 as xlsx.CellObject).t).toBe("n");
    expect((sheet.D2 as xlsx.CellObject).v).toBe(5);
  });

  test("an answer over Excel's cell limit is cut with the marker", async () => {
    const long = "x".repeat(40_000);
    const { sheet } = sheetOf(await standardFile("xlsx", headers, [{ ...rows[0], Answer: long }]));
    const text = String((sheet.C2 as xlsx.CellObject).v);
    expect(text).toHaveLength(32_767);
    expect(text.endsWith("...[truncated]")).toBe(true);
  });

  test("a missing cell is blank, with no row skipped", async () => {
    const { sheet } = sheetOf(await standardFile("xlsx", ["a", "b"], [{ a: "x" }, { a: "y", b: 2 }]));
    expect(xlsx.utils.sheet_to_json(sheet, { header: 1, defval: "" })).toEqual([
      ["a", "b"],
      ["x", ""],
      ["y", 2],
    ]);
  });

  test("an error while reading the batches fails the stream with it", async () => {
    async function* broken() {
      yield [rows[0]];
      throw new Error("database went away");
    }
    await expect(readStream(standardXlsxStream(headers, broken()))).rejects.toThrow("database went away");
  });

  test("batches in a file are the batches of the source", async () => {
    const all: string[] = [];
    for await (const batch of inBatches(rows, 3)) all.push(String(batch.length));
    expect(all).toEqual(["3", "1"]);
  });
});
