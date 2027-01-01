import { createXlsxWorkbook } from "@/lib/analysis-export/xlsx-writer";
import { toSheetNames } from "./sheet-names";
import type { TExportSheet } from "./types";

/** The file's bytes, one sheet after another. `fallbackName` names a chart whose name Excel cannot show. */
export const writeDashboardWorkbook = async (
  sheets: readonly TExportSheet[],
  fallbackName: string
): Promise<Uint8Array<ArrayBuffer>> => {
  const workbook = createXlsxWorkbook();
  const names = toSheetNames(
    sheets.map(({ name }) => name),
    fallbackName
  );
  sheets.forEach(({ intro, header, rows }, index) => {
    const sheet = workbook.addSheet(names[index], header, { intro, fitColumns: true });
    for (const row of rows) sheet.addRow(row);
  });
  return new Uint8Array(await workbook.toBuffer());
};
