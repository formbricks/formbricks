import * as XLSX from "xlsx";
import { EXCEL_EXPORT_META_SHEET } from "../format";

/**
 * An Excel export as 6.2 wrote it (format 1, ENG-7065), made from this version's: the same texts sheet —
 * 6.2 wrote the same rows, keys and headers — with no Survey sheet, and a meta sheet of only `surveyId`,
 * `updatedAt` and `format` 1, very hidden. For the import's tests.
 */
export const toEarlierExcelExport = (
  bytes: Uint8Array,
  { surveyId, updatedAt }: { surveyId: string; updatedAt: string }
): Uint8Array => {
  const book = XLSX.read(bytes, { type: "array" });
  const textsName = book.SheetNames[0];
  const earlier = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(earlier, book.Sheets[textsName], textsName);
  XLSX.utils.book_append_sheet(
    earlier,
    XLSX.utils.aoa_to_sheet([
      ["surveyId", surveyId],
      ["updatedAt", updatedAt],
      ["format", "1"],
    ]),
    EXCEL_EXPORT_META_SHEET
  );
  earlier.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 2 }] };
  return new Uint8Array(
    XLSX.write(earlier, { type: "buffer", bookType: "xlsx", bookSST: true, compression: true }) as Buffer
  );
};
