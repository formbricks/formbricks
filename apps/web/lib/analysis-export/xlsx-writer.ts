/**
 * A small .xlsx writer for the Analysis export's workbook.
 *
 * Why not SheetJS: the vendored community build cannot write a frozen header, and it infers cell
 * types, so the one job that matters here (a code like `01` or `98` stays text) would rest on its
 * heuristics. This writer states every cell's type: text goes out as an inline string, numbers as
 * numbers, blank cells are not written. The file has a frozen header row, an auto-filter over the
 * data, no merged cells and nothing carried by colour.
 *
 * `createXlsxWorkbook` builds the workbook whole in memory; the caller caps its size. `streamXlsxSheet`
 * writes one sheet row by row instead, for an export too big to hold: memory stays at one batch.
 */
import { Readable } from "node:stream";
import { truncateForXlsxCell } from "@/lib/utils/xlsx-cell";
import { type TZipWriter, createZipWriter } from "@/lib/utils/zip-writer";

export type TXlsxCell = string | number | null;

export const XLSX_LIMITS = { rows: 1_048_576, columns: 16_384 } as const;

const MAX_SHEET_NAME_CHARACTERS = 31;

export class XlsxLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxLimitError";
  }
}

// eslint-disable-next-line no-control-regex -- control characters XML 1.0 cannot carry are exactly what is removed
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

// Excel reads `_xHHHH_` as the character with that code, so a text that spells one is written with its
// underscore escaped (`_x005F_`), and reads back as typed.
const OOXML_ESCAPE_LOOKALIKE = /_(?=x[0-9A-Fa-f]{4}_)/g;

const escapeXml = (text: string): string =>
  text
    .replace(XML_ILLEGAL, "")
    .replace(OOXML_ESCAPE_LOOKALIKE, "_x005F_")
    .replace(/[&<>"]/g, (char) => {
      switch (char) {
        case "&":
          return "&amp;";
        case "<":
          return "&lt;";
        case ">":
          return "&gt;";
        default:
          return "&quot;";
      }
    });

/** A, B, ... Z, AA, AB ... for a zero-based column index. */
const columnLetters = (index: number): string => {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCodePoint(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
};

// Styles in xl/styles.xml. Text cells carry Excel's Text format (`@`, numFmtId 49), so a value typed
// over one in Excel stays text too.
const HEADER_STYLE = 1;
const TEXT_STYLE = 2;

const cellXml = (reference: string, cell: TXlsxCell, style?: number): string => {
  if (cell === null) return "";
  if (typeof cell === "number") {
    const styleAttribute = style ? ` s="${style}"` : "";
    return Number.isFinite(cell) ? `<c r="${reference}"${styleAttribute}><v>${cell}</v></c>` : "";
  }
  // XML parsers fold a CR into an LF anyway, so say LF: the same line break in every reader.
  // No `sanitizeFormulaInjection` here: an inline string is never evaluated, and Excel would show
  // the `'` as text (CODING_STANDARDS.md, "File Uploads and Downloads").
  const text = escapeXml(truncateForXlsxCell(cell.replace(/\r\n?/g, "\n")));
  return `<c r="${reference}" s="${style ?? TEXT_STYLE}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
};

const XML_HEADER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;

/**
 * Everything of the package except the sheets themselves: content types, relationships, the workbook
 * and its styles. `xl/worksheets/sheetN.xml` is added by the caller, one entry per name.
 * `[Content_Types].xml` goes first, as Office writes it.
 */
const addWorkbookParts = async (zip: TZipWriter, sheetNames: readonly string[]): Promise<void> => {
  await zip.add(
    "[Content_Types].xml",
    `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheetNames
        .map(
          (_, index) =>
            `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join("") +
      `</Types>`
  );
  await zip.add(
    "_rels/.rels",
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`
  );
  const sheetEntries = sheetNames
    .map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join("");
  await zip.add(
    "xl/workbook.xml",
    `${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${sheetEntries}</sheets>` +
      `</workbook>`
  );
  await zip.add(
    "xl/_rels/workbook.xml.rels",
    `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheetNames
        .map(
          (_, index) =>
            `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`
        )
        .join("") +
      `<Relationship Id="rId${sheetNames.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`
  );
  // Style 0 is plain (numbers), style 1 is a bold Text header, style 2 is Text. No fills with colour,
  // no borders: bold is the only thing the formatting says, and a screen reader or a filter does not
  // need it.
  await zip.add(
    "xl/styles.xml",
    `${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
      `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`
  );
};

type TLimits = { rows: number; columns: number };

/** Throws for a sheet name Excel refuses, and `XlsxLimitError` for a header wider than Excel's columns. */
const assertSheetFits = (name: string, header: readonly string[], limits: TLimits): void => {
  if (name === "" || name.length > MAX_SHEET_NAME_CHARACTERS || /[\\/?*[\]:]/.test(name)) {
    throw new Error(`Not a valid Excel sheet name: "${name}"`);
  }
  if (header.length > limits.columns) {
    throw new XlsxLimitError(
      `A sheet holds at most ${limits.columns} columns, this one needs ${header.length}`
    );
  }
};

export type TXlsxSheetWriter = { addRow: (cells: readonly TXlsxCell[]) => void };

export const createXlsxWorkbook = ({ limits = XLSX_LIMITS }: { limits?: TLimits } = {}) => {
  type TSheet = { name: string; header: readonly string[]; rows: string[] };
  const sheets: TSheet[] = [];
  let cells = 0;

  const addSheet = (name: string, header: readonly string[]): TXlsxSheetWriter => {
    assertSheetFits(name, header, limits);
    const sheet: TSheet = { name, header, rows: [] };
    sheets.push(sheet);
    cells += header.length;

    return {
      addRow: (row) => {
        // +1 for the header row.
        if (sheet.rows.length + 2 > limits.rows) {
          throw new XlsxLimitError(`A sheet holds at most ${limits.rows} rows`);
        }
        const number = sheet.rows.length + 2;
        const cellsXml = row.map((cell, index) => cellXml(`${columnLetters(index)}${number}`, cell)).join("");
        sheet.rows.push(`<row r="${number}">${cellsXml}</row>`);
        cells += row.length;
      },
    };
  };

  const sheetXml = ({ header, rows }: TSheet): string => {
    const lastColumn = columnLetters(Math.max(header.length, 1) - 1);
    const lastRow = rows.length + 1;
    const range = `A1:${lastColumn}${lastRow}`;
    const widths = header
      .map((title, index) => {
        const width = Math.min(Math.max(title.length + 2, 10), 40);
        return `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`;
      })
      .join("");
    const headerCells = header
      .map((title, index) => cellXml(`${columnLetters(index)}1`, title, HEADER_STYLE))
      .join("");
    const headerRow = `<row r="1">${headerCells}</row>`;
    return (
      XML_HEADER +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<dimension ref="${range}"/>` +
      `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="15"/>` +
      `<cols>${widths}</cols>` +
      `<sheetData>${headerRow}${rows.join("")}</sheetData>` +
      `<autoFilter ref="${range}"/>` +
      `<ignoredErrors><ignoredError sqref="${range}" numberStoredAsText="1"/></ignoredErrors>` +
      `</worksheet>`
    );
  };

  const toBuffer = async (): Promise<Buffer> => {
    const zip = createZipWriter({ level: 6 });
    const chunks: Buffer[] = [];
    const read = (async () => {
      for await (const chunk of zip.stream) chunks.push(chunk as Buffer);
    })();
    try {
      await addWorkbookParts(
        zip,
        sheets.map((sheet) => sheet.name)
      );
      for (const [index, sheet] of sheets.entries()) {
        await zip.add(`xl/worksheets/sheet${index + 1}.xml`, sheetXml(sheet));
      }
      await zip.finish();
    } catch (error) {
      zip.abort(error);
      await read.catch(() => undefined);
      throw error;
    }
    await read;
    return Buffer.concat(chunks);
  };

  return { addSheet, toBuffer, cellCount: () => cells };
};

/** One batch of rows for `streamXlsxSheet`: a cell per header, `null` for a blank one. */
export type TXlsxRowBatch = readonly (readonly TXlsxCell[])[];

/**
 * A one-sheet .xlsx, written as the rows arrive: the Standard export's file when Excel is chosen. Memory
 * holds one batch of rows, however many rows there are: the sheet is deflated into the archive while the
 * next batch is read, and a slow reader holds the next batch back (the returned archive is a Readable,
 * pull it or `Readable.toWeb` it into a Response).
 *
 * Cells read as in `createXlsxWorkbook`: text is a text cell (never evaluated), numbers are numbers,
 * a blank is not written. The sheet is plain, as the Standard file always was: no frozen header, no
 * filter, no widths. Those need the row count up front (`dimension`, `autoFilter`) and the whole header
 * pass; nothing in a plain sheet does.
 *
 * Fails the stream with `XlsxLimitError` past Excel's sheet limits; check them before the response is
 * started, as the route does, so that is a refusal and not a broken download. Closing the stream early
 * (the client left) stops reading `batches`.
 */
export const streamXlsxSheet = ({
  sheetName,
  header,
  batches,
  limits = XLSX_LIMITS,
}: {
  sheetName: string;
  header: readonly string[];
  batches: AsyncIterable<TXlsxRowBatch>;
  limits?: TLimits;
}): Readable => {
  assertSheetFits(sheetName, header, limits);

  // Looked up once: a column's letters are the same on every row.
  const letters = header.map((_, index) => columnLetters(index));
  const rowXml = (cells: readonly TXlsxCell[], number: number): string => {
    const cellsXml = cells.map((cell, index) => cellXml(letters[index] + number, cell)).join("");
    return `<row r="${number}">${cellsXml}</row>`;
  };

  async function* sheetXml(): AsyncGenerator<string> {
    yield `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
    yield rowXml(header, 1);
    let number = 1;
    for await (const batch of batches) {
      if (number + batch.length > limits.rows) {
        throw new XlsxLimitError(`A sheet holds at most ${limits.rows} rows`);
      }
      let chunk = "";
      for (const cells of batch) chunk += rowXml(cells, ++number);
      yield chunk;
    }
    yield "</sheetData></worksheet>";
  }

  const zip = createZipWriter({ level: 6 });
  const write = async () => {
    await addWorkbookParts(zip, [sheetName]);
    await zip.add("xl/worksheets/sheet1.xml", Readable.from(sheetXml(), { objectMode: false }));
    await zip.finish();
  };
  write().catch(zip.abort);
  return zip.stream;
};
