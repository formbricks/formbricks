import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import * as xlsx from "xlsx";
import { readZip } from "./__fixtures__/read-zip";
import { XLSX_LIMITS, XlsxLimitError, createXlsxWorkbook, streamXlsxSheet } from "./xlsx-writer";

const build = async (
  sheets: { name: string; header: string[]; rows: (string | number | null)[][] }[]
): Promise<Buffer> => {
  const workbook = createXlsxWorkbook();
  for (const sheet of sheets) {
    const writer = workbook.addSheet(sheet.name, sheet.header);
    for (const row of sheet.rows) writer.addRow(row);
  }
  return workbook.toBuffer();
};

const readBack = (buffer: Buffer) =>
  xlsx.read(buffer, { type: "buffer", cellText: false, raw: true, cellNF: true });

describe("createXlsxWorkbook", () => {
  test("a sheet reads back with its name, header and rows", async () => {
    const buffer = await build([
      { name: "Codes", header: ["a", "b"], rows: [["x", 1]] },
      { name: "Unmapped values", header: ["c"], rows: [] },
    ]);
    const book = readBack(buffer);
    expect(book.SheetNames).toEqual(["Codes", "Unmapped values"]);
    expect(xlsx.utils.sheet_to_json(book.Sheets.Codes, { header: 1 })).toEqual([
      ["a", "b"],
      ["x", 1],
    ]);
    expect(xlsx.utils.sheet_to_json(book.Sheets["Unmapped values"], { header: 1 })).toEqual([["c"]]);
  });

  test("text stays text: 007, 01 and 98 are strings, numbers are numbers", async () => {
    const buffer = await build([
      {
        name: "Codes",
        header: ["code", "n"],
        rows: [
          ["007", 7],
          ["01", 1.5],
        ],
      },
    ]);
    const sheet = readBack(buffer).Sheets.Codes;
    expect(sheet.A2).toMatchObject({ t: "s", v: "007" });
    expect(sheet.B2).toMatchObject({ t: "n", v: 7 });
    expect(sheet.A3).toMatchObject({ t: "s", v: "01" });
    expect(sheet.B3).toMatchObject({ t: "n", v: 1.5 });
  });

  test("blank cells are not written", async () => {
    const buffer = await build([{ name: "S", header: ["a", "b", "c"], rows: [["x", null, "z"]] }]);
    const sheet = readBack(buffer).Sheets.S;
    expect(sheet.B2).toBeUndefined();
    expect(sheet.C2.v).toBe("z");
  });

  test("keeps Arabic, line breaks, quotes and XML special characters in a cell", async () => {
    const text = "أحمر\nline 2 <b> & \"quoted\" 'single'";
    const buffer = await build([{ name: "S", header: ["a"], rows: [[text]] }]);
    expect(readBack(buffer).Sheets.S.A2.v).toBe(text);
  });

  test("a leading space or line break survives, and control characters Excel refuses are dropped", async () => {
    const buffer = await build([{ name: "S", header: ["a"], rows: [["  padded\u0001\u0008"]] }]);
    expect(readBack(buffer).Sheets.S.A2.v).toBe("  padded");
  });

  test("a text that starts like a formula is written verbatim as a Text-format cell, not a formula", async () => {
    const buffer = await build([{ name: "S", header: ["=h"], rows: [["=SUM(A1)", "-5 stars", -3]] }]);
    const sheet = readBack(buffer).Sheets.S;
    expect(sheet.A1).toMatchObject({ t: "s", v: "=h", z: "@" });
    expect(sheet.A1.f).toBeUndefined();
    expect(sheet.A2).toMatchObject({ t: "s", v: "=SUM(A1)", z: "@" });
    expect(sheet.A2.f).toBeUndefined();
    expect(sheet.B2).toMatchObject({ t: "s", v: "-5 stars", z: "@" });
    expect(sheet.C2).toMatchObject({ t: "n", v: -3 });
    expect(sheet.C2.z).not.toBe("@");
  });

  test("the header row is frozen, filtered, has no merged cells, and no colour carries meaning", async () => {
    const buffer = await build([
      {
        name: "S",
        header: ["a", "b"],
        rows: [
          ["x", "y"],
          ["z", "w"],
        ],
      },
    ]);
    const files = Object.fromEntries(
      readZip(buffer).map((entry) => [entry.name, entry.data.toString("utf8")])
    );
    const sheetXml = files["xl/worksheets/sheet1.xml"];
    expect(sheetXml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(sheetXml).toContain('<autoFilter ref="A1:B3"/>');
    expect(sheetXml).not.toContain("mergeCell");
    expect(files["xl/styles.xml"]).not.toMatch(/fgColor|bgColor|<color /);
  });

  test("a sheet with only a header still filters that header", async () => {
    const buffer = await build([{ name: "S", header: ["a", "b"], rows: [] }]);
    const sheetXml = readZip(buffer)
      .find((entry) => entry.name === "xl/worksheets/sheet1.xml")
      ?.data.toString("utf8");
    expect(sheetXml).toContain('<autoFilter ref="A1:B1"/>');
  });

  test("lines above the header move the table down, frozen and filtered from its header on", async () => {
    const workbook = createXlsxWorkbook();
    const intro = ["NPS", "=1+1"];
    workbook.addSheet("NPS", ["a", "b"], { intro }).addRow(["x", 1]);
    workbook.addSheet("Failed", [], { intro: ["CSAT", "Failed to load"] });
    const buffer = await workbook.toBuffer();
    const book = readBack(buffer);
    expect(xlsx.utils.sheet_to_json(book.Sheets.NPS, { header: 1 })).toEqual([
      ["NPS"],
      ["=1+1"],
      ["a", "b"],
      ["x", 1],
    ]);
    expect(book.Sheets.NPS.A2.f).toBeUndefined();
    expect(book.Sheets.NPS["!autofilter"]).toEqual({ ref: "A3:B4" });
    const [sheet] = readZip(buffer).filter(({ name }) => name === "xl/worksheets/sheet1.xml");
    expect(sheet.data.toString("utf8")).toContain('ySplit="3" topLeftCell="A4"');
    expect(xlsx.utils.sheet_to_json(book.Sheets.Failed, { header: 1 })).toEqual([
      ["CSAT"],
      ["Failed to load"],
    ]);
    expect(book.Sheets.Failed["!autofilter"]).toBeUndefined();
  });

  test("a column made to fit is as wide as its longest cell, up to a point", async () => {
    const workbook = createXlsxWorkbook();
    const row = ["Dec 24, 2026, 5:13 PM", 3, "x".repeat(500)];
    workbook
      .addSheet("Fitted", ["When", "A longer title than its cells", "Comment"], { fitColumns: true })
      .addRow(row);
    workbook.addSheet("Plain", ["When"]).addRow([row[0]]);
    const xml = Object.fromEntries(
      readZip(await workbook.toBuffer()).map(({ name, data }) => [name, data.toString("utf8")])
    );
    const widths = (sheet: string) =>
      [...xml[sheet].matchAll(/ width="(\d+)"/g)].map(([, width]) => Number(width));
    expect(widths("xl/worksheets/sheet1.xml")).toEqual([23, 31, 60]);
    expect(widths("xl/worksheets/sheet2.xml")).toEqual([10]);
  });

  test("text over Excel's 32,767 character cell limit is cut so the file still opens", async () => {
    const buffer = await build([{ name: "S", header: ["a"], rows: [["x".repeat(40000)]] }]);
    expect(String(readBack(buffer).Sheets.S.A2.v)).toHaveLength(32767);
  });

  test("refuses more rows or columns than Excel can hold, instead of writing a broken file", () => {
    expect(XLSX_LIMITS).toEqual({ rows: 1_048_576, columns: 16_384 });
    const tight = createXlsxWorkbook({ limits: { rows: 3, columns: 2 } });
    expect(() => tight.addSheet("S", ["a", "b", "c"])).toThrow(XlsxLimitError);
    const writer = tight.addSheet("T", ["a"]);
    writer.addRow(["1"]);
    writer.addRow(["2"]);
    expect(() => writer.addRow(["3"])).toThrow(XlsxLimitError);
  });

  test("counts every cell position, blank or not, header included, for a size cap", () => {
    const workbook = createXlsxWorkbook();
    const writer = workbook.addSheet("S", ["a", "b"]);
    writer.addRow(["x", null]);
    expect(workbook.cellCount()).toBe(4);
  });

  test("refuses a sheet name Excel rejects", () => {
    const workbook = createXlsxWorkbook();
    expect(() => workbook.addSheet("a/b", ["a"])).toThrow(/sheet name/i);
    expect(() => workbook.addSheet("x".repeat(32), ["a"])).toThrow(/sheet name/i);
  });
});

async function* batchesOf(...batches: (string | number | null)[][][]) {
  for (const batch of batches) yield Promise.resolve(batch);
}

const collect = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

describe("streamXlsxSheet", () => {
  const stream = (
    header: string[],
    batches: AsyncIterable<(string | number | null)[][]>,
    limits?: { rows: number; columns: number }
  ) => collect(streamXlsxSheet({ sheetName: "Response Data", header, batches, limits }));

  test("a sheet reads back with its name, header and every batch's rows in order", async () => {
    const buffer = await stream(
      ["a", "b"],
      batchesOf(
        [["x", 1]],
        [
          ["y", 2],
          ["z", 3],
        ]
      )
    );
    const book = readBack(buffer);
    expect(book.SheetNames).toEqual(["Response Data"]);
    expect(xlsx.utils.sheet_to_json(book.Sheets["Response Data"], { header: 1 })).toEqual([
      ["a", "b"],
      ["x", 1],
      ["y", 2],
      ["z", 3],
    ]);
  });

  test("text stays text and is never evaluated; numbers are numbers; a blank is not written", async () => {
    const payloads = ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "007", "\tTab", "'quoted"];
    const buffer = await stream(
      ["v"],
      batchesOf(
        payloads.map((value) => [value]),
        [[5], [null]]
      )
    );
    const sheet = readBack(buffer).Sheets["Response Data"];
    payloads.forEach((value, index) => {
      const cell = sheet[`A${index + 2}`] as xlsx.CellObject;
      expect(cell.t).toBe("s");
      expect(cell.v).toBe(value);
      expect(cell.f).toBeUndefined();
    });
    expect((sheet[`A${payloads.length + 2}`] as xlsx.CellObject).t).toBe("n");
    expect(sheet[`A${payloads.length + 3}`]).toBeUndefined();
  });

  test("text over Excel's cell limit is cut and says so, in the header too", async () => {
    const buffer = await stream(["h".repeat(40000)], batchesOf([["x".repeat(40000)]]));
    const sheet = readBack(buffer).Sheets["Response Data"];
    for (const ref of ["A1", "A2"]) {
      const text = String((sheet[ref] as xlsx.CellObject).v);
      expect(text).toHaveLength(32767);
      expect(text.endsWith("...[truncated]")).toBe(true);
    }
  });

  test("characters XML cannot hold are dropped, markup is escaped, Arabic and emoji survive", async () => {
    const buffer = await stream(["v"], batchesOf([["a\u0000b\u0008c <b>&\"' مرحبا 😀"]]));
    expect(String((readBack(buffer).Sheets["Response Data"].A2 as xlsx.CellObject).v)).toBe(
      "abc <b>&\"' مرحبا 😀"
    );
  });

  test("a text that spells an Excel character escape is written as typed", async () => {
    const buffer = await stream(["v"], batchesOf([["_x0041_"], ["a_x005F_b"], ["snake_case_x"]]));
    const sheet = readBack(buffer).Sheets["Response Data"];
    expect(["A2", "A3", "A4"].map((ref) => (sheet[ref] as xlsx.CellObject).v)).toEqual([
      "_x0041_",
      "a_x005F_b",
      "snake_case_x",
    ]);
  });

  test("a sheet with no rows is the header alone", async () => {
    const buffer = await stream(["a"], batchesOf());
    expect(xlsx.utils.sheet_to_json(readBack(buffer).Sheets["Response Data"], { header: 1 })).toEqual([
      ["a"],
    ]);
  });

  test("a reader that does not pull holds the batches back: memory is not the dataset", async () => {
    const pulled: number[] = [];
    async function* many() {
      for (let i = 0; i < 400; i++) {
        pulled.push(i);
        // Incompressible, so the deflate stage cannot swallow it.
        yield Promise.resolve([[randomBytes(30_000).toString("base64")]]);
      }
    }
    const archive = streamXlsxSheet({ sheetName: "S", header: ["n"], batches: many() });
    // Filling the buffers takes longer under load. Wait for two equal counts after reading starts.
    let previous = 0;
    await vi.waitUntil(
      () => {
        const settled = pulled.length > 0 && pulled.length === previous;
        previous = pulled.length;
        return settled;
      },
      { interval: 200, timeout: 3000 }
    );
    const held = pulled.length;
    // Read ahead stops at the stream buffers (a few MB here), well short of the 400 batches (16 MB)...
    expect(held).toBeLessThan(150);
    // ...and stays there: it does not creep on.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pulled).toHaveLength(held);

    // Once a reader comes, it all arrives.
    await collect(archive);
    expect(pulled).toHaveLength(400);
  });

  test("refuses a header or sheet name Excel rejects before it starts", () => {
    expect(() => streamXlsxSheet({ sheetName: "a/b", header: ["a"], batches: batchesOf() })).toThrow(
      /sheet name/i
    );
    expect(() =>
      streamXlsxSheet({
        sheetName: "S",
        header: ["a", "b", "c"],
        batches: batchesOf(),
        limits: { rows: 10, columns: 2 },
      })
    ).toThrow(XlsxLimitError);
  });

  test("fails the stream past Excel's row limit, instead of writing a file Excel cannot open", async () => {
    await expect(
      stream(["a"], batchesOf([["1"], ["2"]], [["3"]]), { rows: 3, columns: 2 })
    ).rejects.toBeInstanceOf(XlsxLimitError);
    // Exactly the limit, header included, fits.
    await expect(stream(["a"], batchesOf([["1"], ["2"]]), { rows: 3, columns: 2 })).resolves.toBeInstanceOf(
      Buffer
    );
  });

  test("a failure while reading the batches destroys the stream with that error", async () => {
    async function* broken(): AsyncGenerator<(string | number | null)[][]> {
      yield [["1"]];
      await Promise.reject(new Error("database went away"));
    }
    await expect(stream(["a"], broken())).rejects.toThrow("database went away");
  });

  test("closing the stream early stops reading the batches", async () => {
    let finished = false;
    async function* endless(): AsyncGenerator<(string | number | null)[][]> {
      try {
        for (;;) yield Promise.resolve([["x".repeat(1000)]]);
      } finally {
        finished = true;
      }
    }
    const archive = streamXlsxSheet({ sheetName: "S", header: ["a"], batches: endless() });
    for await (const _chunk of archive) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(finished).toBe(true);
  });
});
