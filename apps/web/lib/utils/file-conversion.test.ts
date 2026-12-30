import { AsyncParser } from "@json2csv/node";
import { parse } from "csv-parse/sync";
import { describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { convertToCsv, toCsvLine, toCsvRow } from "./file-conversion";
import { XLSX_MAX_CELL_LENGTH } from "./xlsx-cell";

// Mock the logger to capture error calls
vi.mock("@formbricks/logger", () => ({
  logger: { error: vi.fn() },
}));

describe("convertToCsv", () => {
  const fields = ["name", "age"];
  const data = [
    { name: "Alice", age: 30 },
    { name: "Bob", age: 25 },
  ];

  test("should convert JSON array to CSV string with header", async () => {
    const csv = await convertToCsv(fields, data);
    const lines = csv.trim().split("\n");
    // json2csv quotes headers by default
    expect(lines[0]).toBe('"name","age"');
    expect(lines[1]).toBe('"Alice",30');
    expect(lines[2]).toBe('"Bob",25');
  });

  test("should keep text over the Excel cell limit in full", async () => {
    const long = "a".repeat(XLSX_MAX_CELL_LENGTH + 500);
    const csv = await convertToCsv(["answer"], [{ answer: long }]);
    expect(csv.trim().split("\n")[1]).toBe(`"${long}"`);
  });

  test("should log an error and throw when conversion fails", async () => {
    const parseError = new Error("Test parse error");
    const parseSpy = vi.spyOn(AsyncParser.prototype, "parse").mockImplementation(
      () =>
        ({
          promise: () => Promise.reject(parseError),
        }) as unknown as ReturnType<AsyncParser<object, object>["parse"]>
    );

    await expect(convertToCsv(fields, data)).rejects.toThrow(
      expect.objectContaining({ message: "Failed to convert to CSV", cause: parseError })
    );
    expect(logger.error).toHaveBeenCalledWith(
      { errName: "Error", errStack: expect.any(String) },
      "Failed to convert to CSV"
    );

    parseSpy.mockRestore();
  });

  test("should defang formula injection payloads in cell values", async () => {
    const payloads = [
      '=HYPERLINK("https://evil.tld","Click")',
      "+1+1",
      "-2+3",
      "@SUM(A1:A2)",
      "\tleading-tab",
      "\rleading-cr",
    ];
    const rows = payloads.map((p) => ({ name: p, age: 0 }));
    const csv = await convertToCsv(["name", "age"], rows);
    const lines = csv.trim().split("\n").slice(1); // drop header
    payloads.forEach((p, i) => {
      // each value should be prefixed with a single quote so the spreadsheet
      // app treats it as text rather than a formula
      expect(lines[i].startsWith(`"'${p.charAt(0)}`)).toBe(true);
    });
  });

  test("should defang formula injection in field/header names", async () => {
    const csv = await convertToCsv(["=evil", "age"], [{ "=evil": "x", age: 1 }]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe('"\'=evil","age"');
    expect(lines[1]).toBe('"x",1');
  });

  test("should not alter benign strings", async () => {
    const csv = await convertToCsv(["name"], [{ name: "Alice = Bob" }]);
    const lines = csv.trim().split("\n");
    expect(lines[1]).toBe('"Alice = Bob"');
  });

  test("reads back to the same cells, defanged, with quotes, commas, line breaks and blanks", async () => {
    const columns = ["text", "n", "blank", "formula"];
    const rows = [
      { text: 'He said "hi", then\r\nleft', n: 3.5, blank: "", formula: "=SUM(A1:A9)" },
      { text: "مرحبا 😀", n: -2, blank: "", formula: "@cmd" },
    ];
    const csv = await convertToCsv(columns, rows);
    expect(parse(csv)).toEqual([
      columns,
      ['He said "hi", then\r\nleft', "3.5", "", "'=SUM(A1:A9)"],
      ["مرحبا 😀", "-2", "", "'@cmd"],
    ]);
  });

  test("writes the header alone when there are no rows", async () => {
    expect(await convertToCsv(["a", "b"], [])).toBe('"a","b"');
  });

  test("should preserve distinct columns whose labels collide after sanitization", async () => {
    // "=field" and "'=field" both render as "'=field" once defanged, but the
    // underlying row keys must stay distinct so neither cell is dropped.
    const csv = await convertToCsv(["=field", "'=field"], [{ "=field": "a", "'=field": "b" }]);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe('"\'=field","\'=field"');
    expect(lines[1]).toBe('"a","b"');
  });
});

describe("toCsvLine", () => {
  test("quotes strings, leaves numbers bare, and ends with CRLF", () => {
    expect(toCsvLine(["run_1", 42, "surveys"])).toBe('"run_1",42,"surveys"\r\n');
  });

  test("doubles quotes inside a string so commas and quotes can't break the row", () => {
    expect(toCsvLine(['He said "hi", then left'])).toBe('"He said ""hi"", then left"\r\n');
  });

  test("writes null and undefined as empty cells", () => {
    expect(toCsvLine(["a", null, undefined, "b"])).toBe('"a",,,"b"\r\n');
  });

  test.each(["=SUM(A1)", "+1", "-1", "@cmd", "\tlead", "\rlead"])(
    "defangs %j so a spreadsheet won't run it as a formula",
    (value) => {
      expect(toCsvLine([value])).toBe(`"'${value}"\r\n`);
    }
  );

  test("keeps a newline inside a quoted cell", () => {
    expect(toCsvLine(["line one\nline two"])).toBe('"line one\nline two"\r\n');
  });
});

describe("toCsvRow", () => {
  test("writes the cells of toCsvLine with no line ending", () => {
    const cells = ["run_1", 42, null, undefined, '=cmd "x"'];
    expect(toCsvRow(cells)).toBe('"run_1",42,,,"\'=cmd ""x"""');
    expect(toCsvLine(cells)).toBe(`${toCsvRow(cells)}\r\n`);
  });

  test("writes the same cells as convertToCsv for strings, numbers and blanks", async () => {
    const fields = ["a", "b", "c"];
    const rows = [
      { a: 'He said "hi"', b: 7, c: "+1" },
      { a: "line\nbreak", b: -0.5, c: "" },
    ];
    const csv = await convertToCsv(fields, rows);
    const expected = [
      toCsvRow(fields),
      ...rows.map((row) => toCsvRow(fields.map((f) => row[f as "a"]))),
    ].join("\n");
    expect(csv).toBe(expected);
  });
});
