import { ZId } from "@formbricks/types/common";
import { createTrustPolicy } from "@/lib/csp/trusted-types";
import {
  EXCEL_EXPORT_EARLIER_META_ROWS,
  EXCEL_EXPORT_KEY_HEADER,
  EXCEL_EXPORT_META_ROWS,
  EXCEL_EXPORT_META_SHEET,
  EXCEL_EXPORT_META_SURVEY_ID,
  findEarlierLanguageColumns,
  isEarlierExcelExportMetaLayout,
  isExcelExportMetaLayout,
} from "@/modules/survey/excel-export/format";
import { type TZipArchive, openZipArchive } from "@/modules/survey/import/core/zip";
import {
  TRANSLATIONS_INFO_KIND_LABEL,
  TRANSLATIONS_INFO_SHEET,
  TRANSLATIONS_KIND,
  TRANSLATIONS_LOCATOR_HEADER,
  TRANSLATIONS_SHEET,
  hasDefaultMarker,
} from "@/modules/survey/translations-excel/format";
import { closeXmlElements, xmlBeforeElement } from "./xml-head";

/**
 * Whether an `.xlsx` is laid out as a Formbricks Excel export (ENG-6809), told in the browser from a few
 * parts of it: the workbook's meta sheet `formbricks` comes after its first sheet and is laid out as this
 * version or 6.2 wrote it (`isExcelExportMetaLayout`, `isEarlierExcelExportMetaLayout`: the rules the
 * server's reader holds it to), with a survey id; and the first sheet, the texts, has the key column,
 * `key` in column A, and, in 6.2's layout, a header row the server can tell the default text's column in
 * (`findEarlierLanguageColumns`).
 *
 * Without Formbricks AI, the import dialog uploads only such a workbook: the server reads it without AI
 * when the survey it names is one the user may update, and sends any other workbook to the AI document
 * import. It is a hint for the user's sake, never a check the server relies on: the server reads and
 * checks the file again, under its own limits, and decides.
 *
 * The archive is opened with the upload's zip guard (`openZipArchive`), so a zip bomb costs its
 * directory here as it does on the server. Anything that cannot be read is not an export.
 */

/** Column letters by zero-based index, as far as the meta sheet's cells reach. */
const COLUMNS = "ABC";

/** How far down a sheet the translations header markers are looked for. */
const TRANSLATIONS_HEADER_ROWS = 20;

const RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const OFFICE_DOCUMENT_TYPE = `${RELATIONSHIPS_NS}/officeDocument`;
const SHARED_STRINGS_TYPE = `${RELATIONSHIPS_NS}/sharedStrings`;

/** Shared strings parsed at least this many at a time, so a sheet's lookups cost few re-reads. */
const SHARED_STRINGS_MIN_BATCH = 64;

const readXmlText = (archive: TZipArchive, path: string): string | null => {
  const bytes = archive.read(path);
  return bytes ? new TextDecoder().decode(bytes) : null;
};

// Vouches for a workbook's XML, which is only parsed and read, never put on the page.
const workbookXmlPolicy = createTrustPolicy("formbricks-workbook-xml");

const parseXmlText = (text: string): Document | null => {
  const document = new DOMParser().parseFromString(workbookXmlPolicy.html(text), "application/xml");
  return document.getElementsByTagName("parsererror").length > 0 ? null : document;
};

const parseXml = (archive: TZipArchive, path: string): Document | null => {
  const text = readXmlText(archive, path);
  return text === null ? null : parseXmlText(text);
};

/**
 * A sheet's first `rows` row elements, parsed without the rest. The format stores rows in ascending
 * order, so these hold every cell of the first `rows` rows; a writer that broke the order could hide its
 * header past them, and this hint would then call the file "other" while the server still reads it.
 */
const parseSheetHead = (archive: TZipArchive, path: string, rows: number): Document | null => {
  const text = readXmlText(archive, path);
  if (text === null) return null;
  const { head, cut } = xmlBeforeElement(text, "row", rows);
  return parseXmlText(cut ? closeXmlElements(head, ["worksheet", "sheetData"]) : text);
};

/**
 * A workbook's shared strings by index, parsed only as far as a lookup reaches: a sheet's first rows use
 * the first strings, and a large questionnaire's table must not be parsed whole to read them.
 */
const createSharedStrings = (
  archive: TZipArchive,
  part: string | null
): { at: (index: number) => string; loadAll: () => void } => {
  let text: string | null | undefined;
  let items: string[] = [];
  let complete = false;
  let requested = 0;
  /** Parses the first `count` items, or all of them; returns whether the table is now complete. */
  const load = (count: number): boolean => {
    text ??= part ? readXmlText(archive, part) : null;
    if (text === null) {
      complete = true;
      return complete;
    }
    const { head, cut } = xmlBeforeElement(text, "si", count);
    // A cut that lands somewhere the count misread (a tag inside a comment, say) leaves a head that does
    // not parse: read the whole table then, as before this bound.
    const headDocument = cut ? parseXmlText(closeXmlElements(head, ["sst"])) : null;
    const document = headDocument ?? parseXmlText(text);
    items = document ? elements(document, "si").map(itemText) : [];
    complete = headDocument === null;
    return complete;
  };
  return {
    at: (index) => {
      if (!Number.isSafeInteger(index) || index < 0) return "";
      // The count can miss (`<si` inside a comment counts too), so a head may hold fewer items than
      // asked for: ask again, at least twice as many each time, until the index is in or the table is.
      let done = complete;
      while (index >= items.length && !done) {
        requested = Math.max(index + 1, requested * 2, SHARED_STRINGS_MIN_BATCH);
        done = load(requested);
      }
      return items[index] ?? "";
    },
    // A reader that walks a whole sheet needs most of the table: one parse beats growing it by halves.
    loadAll: () => {
      if (!complete) load(Number.POSITIVE_INFINITY);
    },
  };
};

const elements = (node: Document | Element, localName: string): Element[] =>
  Array.from(node.getElementsByTagNameNS("*", localName));

/** A relationship's target as an archive path, resolved from the part that names it. */
const resolvePart = (fromPart: string, target: string): string =>
  new URL(target, `https://part/${fromPart}`).pathname.slice(1);

/** Where a part's relationships are: `xl/workbook.xml` → `xl/_rels/workbook.xml.rels`. */
const relationshipsOf = (part: string): string => {
  const slash = part.lastIndexOf("/");
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
};

/** The relationships of `part`, by id and by type. */
const readRelationships = (archive: TZipArchive, part: string) => {
  const document = parseXml(archive, relationshipsOf(part));
  const relationships = document ? elements(document, "Relationship") : [];
  const targetOf = (relationship: Element | undefined) => {
    const target = relationship?.getAttribute("Target");
    return target ? resolvePart(part, target) : null;
  };
  return {
    byId: (id: string) =>
      targetOf(relationships.find((relationship) => relationship.getAttribute("Id") === id)),
    byType: (type: string) =>
      targetOf(relationships.find((relationship) => relationship.getAttribute("Type") === type)),
  };
};

/** A string item's text: its runs' texts, without the phonetic guides some editors add. */
const itemText = (item: Element): string =>
  elements(item, "t")
    .filter((text) => text.parentElement?.localName !== "rPh")
    .map((text) => text.textContent ?? "")
    .join("");

/** A cell reference's column and row, zero-based: `AB12` → column 27, row 11. */
const parseReference = (reference: string): { column: number; row: number } | null => {
  const match = /^([A-Z]{1,3})(\d{1,7})$/.exec(reference);
  if (!match) return null;
  let column = 0;
  // `A` is 1: the letters are A–Z, matched above.
  for (const letter of match[1]) column = column * 26 + (letter.codePointAt(0) ?? 0) - 64;
  return { column: column - 1, row: Number(match[2]) - 1 };
};

/**
 * A sheet's cells by reference (`A1`), as text; shared strings read only when a cell needs them. `maxRow`
 * bounds the cells collected.
 */
const readCells = (
  sheet: Document,
  sharedString: (index: number) => string,
  maxRow = Number.POSITIVE_INFINITY
): Map<string, string> => {
  const cells = new Map<string, string>();
  for (const cell of elements(sheet, "c")) {
    const reference = cell.getAttribute("r");
    if (!reference || (parseReference(reference)?.row ?? Number.POSITIVE_INFINITY) > maxRow) continue;
    const type = cell.getAttribute("t");
    const value = elements(cell, "v")[0]?.textContent ?? "";
    if (type === "s") {
      cells.set(reference, sharedString(Number(value)));
    } else if (type === "inlineStr") {
      const item = elements(cell, "is")[0];
      cells.set(reference, item ? itemText(item) : "");
    } else {
      cells.set(reference, value);
    }
  }
  return cells;
};

/**
 * What an `.xlsx` is to the import dialog: an Excel export, this version's or 6.2's, a translations
 * workbook (which belongs in the editor's Language tab), or any other workbook.
 */
export type TExcelExportFileKind = "export" | "translations" | "other";

/** The meta sheet's layout and the row of its survey id; `null` for a meta sheet of neither. */
const metaLayoutOf = (
  cellAt: (row: number, column: number) => string
): { isEarlier: boolean; surveyIdRow: number } | null => {
  if (isExcelExportMetaLayout(cellAt)) {
    return { isEarlier: false, surveyIdRow: EXCEL_EXPORT_META_ROWS.indexOf(EXCEL_EXPORT_META_SURVEY_ID) };
  }
  if (isEarlierExcelExportMetaLayout(cellAt)) {
    return {
      isEarlier: true,
      surveyIdRow: EXCEL_EXPORT_EARLIER_META_ROWS.indexOf(EXCEL_EXPORT_META_SURVEY_ID),
    };
  }
  return null;
};

/**
 * The texts sheet's header row, the first whose column A reads `key`, as the server finds it: its texts by
 * column. `null` without one.
 */
const readHeaderRow = (cells: Map<string, string>): string[] | null => {
  const parsed = [...cells.entries()].flatMap(([reference, text]) => {
    const at = parseReference(reference);
    return at ? [{ ...at, text }] : [];
  });
  const keyRows = parsed.filter(({ column, text }) => column === 0 && text === EXCEL_EXPORT_KEY_HEADER);
  if (keyRows.length === 0) return null;
  const headerRow = Math.min(...keyRows.map(({ row }) => row));
  const header: string[] = [];
  for (const { row, column, text } of parsed) if (row === headerRow) header[column] = text;
  return Array.from(header, (text) => text ?? "");
};

type TCellsOfSheet = (sheet: Element, maxRow: number) => Map<string, string> | null;

/** Whether a workbook's Info sheet names this file's kind as translations. */
const infoSaysTranslations = (sheets: Element[], cellsOfSheet: TCellsOfSheet): boolean => {
  const info = sheets.find(
    (sheet) => sheet.getAttribute("name")?.toLowerCase() === TRANSLATIONS_INFO_SHEET.toLowerCase()
  );
  const cells = info ? cellsOfSheet(info, TRANSLATIONS_HEADER_ROWS) : null;
  if (!cells) return false;
  const values = new Set([...cells.values()].map((value) => value.trim().toLowerCase()));
  return values.has(TRANSLATIONS_INFO_KIND_LABEL) && values.has(TRANSLATIONS_KIND);
};

/** Whether a sheet carries the translations markers: a Locator header and a default-marked language. */
const sheetHasTranslationsMarkers = (sheet: Element, cellsOfSheet: TCellsOfSheet): boolean => {
  const cells = cellsOfSheet(sheet, TRANSLATIONS_HEADER_ROWS);
  if (!cells) return false;
  const values = [...cells.values()].map((value) => value.trim());
  const hasLocator = values.some(
    (value) => value.toLowerCase() === TRANSLATIONS_LOCATOR_HEADER.toLowerCase()
  );
  const hasDefault = values.some((value) => hasDefaultMarker(value));
  return hasLocator && hasDefault;
};

/**
 * A translations workbook (ENG-4009) has no `formbricks` meta sheet; tell it by the Info sheet's kind, the
 * first sheet's header markers, or the sheet named `Translations` when a cover sheet was inserted ahead of
 * it. A survey export has the meta sheet and is never passed here, so a question called "Locator" cannot
 * misclassify it. Only those sheets are read, and only their first rows: the file may be a large
 * questionnaire, and this hint must not walk it cell by cell.
 */
const isTranslationsArchive = (sheets: Element[], cellsOfSheet: TCellsOfSheet): boolean => {
  if (infoSaysTranslations(sheets, cellsOfSheet)) return true;
  const first = sheets[0];
  if (first && sheetHasTranslationsMarkers(first, cellsOfSheet)) return true;
  const named = sheets.find(
    (sheet) => sheet.getAttribute("name")?.toLowerCase() === TRANSLATIONS_SHEET.toLowerCase()
  );
  return named !== undefined && named !== first && sheetHasTranslationsMarkers(named, cellsOfSheet);
};

/** What an opened archive is laid out as; see `TExcelExportFileKind`. */
export const getExcelExportArchiveKind = (archive: TZipArchive): TExcelExportFileKind => {
  const workbookPart = readRelationships(archive, "").byType(OFFICE_DOCUMENT_TYPE);
  const workbook = workbookPart ? parseXml(archive, workbookPart) : null;
  if (!workbookPart || !workbook) return "other";

  const sheets = elements(workbook, "sheet");
  const relationships = readRelationships(archive, workbookPart);

  const sharedStrings = createSharedStrings(archive, relationships.byType(SHARED_STRINGS_TYPE));

  // Only the rows up to `maxRow` are parsed: the translations markers live in the header, and telling
  // what a workbook is must not parse a large questionnaire's sheet whole.
  const cellsOfSheet = (sheet: Element, maxRow: number): Map<string, string> | null => {
    const relationshipId = sheet.getAttributeNS(RELATIONSHIPS_NS, "id");
    const part = relationshipId ? relationships.byId(relationshipId) : null;
    const document = part ? parseSheetHead(archive, part, maxRow + 1) : null;
    return document ? readCells(document, sharedStrings.at, maxRow) : null;
  };

  const hasMetaSheet = sheets.some((sheet) => sheet.getAttribute("name") === EXCEL_EXPORT_META_SHEET);
  if (!hasMetaSheet && isTranslationsArchive(sheets, cellsOfSheet)) return "translations";

  const metaIndex = sheets.findIndex((sheet) => sheet.getAttribute("name") === EXCEL_EXPORT_META_SHEET);
  // The texts sheet comes first; the meta sheet after it.
  if (metaIndex < 1) return "other";
  const relationshipId = sheets[metaIndex].getAttributeNS(RELATIONSHIPS_NS, "id");
  const metaPart = relationshipId ? relationships.byId(relationshipId) : null;
  const meta = metaPart ? parseXml(archive, metaPart) : null;
  if (!meta) return "other";

  sharedStrings.loadAll();
  const cells = readCells(meta, sharedStrings.at);

  const cellAt = (row: number, column: number) => cells.get(`${COLUMNS[column]}${row + 1}`) ?? "";
  const layout = metaLayoutOf(cellAt);
  if (!layout || !ZId.safeParse(cellAt(layout.surveyIdRow, 1).trim()).success) return "other";

  // The texts sheet's key column, as the server finds it: a row whose column A reads `key`.
  const textsId = sheets[0].getAttributeNS(RELATIONSHIPS_NS, "id");
  const textsPart = textsId ? relationships.byId(textsId) : null;
  const texts = textsPart ? parseXml(archive, textsPart) : null;
  if (!texts) return "other";
  const header = readHeaderRow(readCells(texts, sharedStrings.at));
  if (!header) return "other";
  return layout.isEarlier && !findEarlierLanguageColumns(header) ? "other" : "export";
};

/** What an `.xlsx` the user picked is laid out as. Never throws: unreadable is any other workbook. */
export const getExcelExportFileKind = async (file: Blob): Promise<TExcelExportFileKind> => {
  try {
    return getExcelExportArchiveKind(openZipArchive(new Uint8Array(await file.arrayBuffer())));
  } catch {
    return "other";
  }
};
