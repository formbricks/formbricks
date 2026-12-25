import { AsyncParser } from "@json2csv/node";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { sanitizeFormulaInjection } from "./csv-cell";

// The cell helpers live in `csv-cell.ts`, which the browser can import too; re-exported for callers here.
export { sanitizeFormulaInjection, toCsvLine, toCsvRow, type TCsvCell } from "./csv-cell";

export const convertToCsv = async (fields: string[], jsonData: Record<string, string | number>[]) => {
  let csv: string = "";

  // Field descriptors preserve the original lookup key while overriding the
  // rendered label and cell value with sanitized versions.
  const parser = new AsyncParser({
    fields: fields.map((name) => ({
      label: sanitizeFormulaInjection(name),
      value: (row: Record<string, string | number>) => sanitizeFormulaInjection(row[name]),
    })),
  });

  try {
    csv = await parser.parse(jsonData).promise();
  } catch (err) {
    logger.error(loggableError(err), "Failed to convert to CSV");
    throw new Error("Failed to convert to CSV", { cause: err });
  }

  return csv;
};
