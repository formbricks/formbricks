import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import { openZipArchive } from "@/modules/survey/import/core/zip";
import { readCheckedWorkbook } from "@/modules/survey/import/document/read-sheet";
import {
  EXCEL_EXPORT_SHEETS,
  ExcelExportNotRecognizedError,
  type TExcelExportRead,
  excelExportFromBook,
} from "../read";

/** An Excel export's bytes read as the upload's worker reads them: the archive, the checked parse, the sheets. */
export const readExportBytes = (bytes: Uint8Array): TExcelExportRead =>
  excelExportFromBook(readCheckedWorkbook(openZipArchive(bytes), EXCEL_EXPORT_SHEETS));

/** Why a read refused the workbook: `not_recognized`, or the first invalid param's code; `undefined` if it read. */
export const refusalOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof ExcelExportNotRecognizedError) return "not_recognized";
    if (error instanceof SurveyImportInputError) return String(error.invalidParams[0]?.code);
    throw error;
  }
  return undefined;
};
