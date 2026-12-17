import { parse } from "csv-parse/sync";
import type { TFeedbackCSVData } from "@/modules/ee/unify-feedback/sources/types";

// A short record omits keys, so keep the original header for validation and mapping.
export const parseFeedbackCsv = (csv: string): TFeedbackCSVData => {
  let headers: string[] = [];
  const rows = parse<Record<string, string>>(csv, {
    columns: (header) => {
      headers = header;
      return header;
    },
    relax_column_count: true,
    skip_empty_lines: true,
  });
  return { headers, rows };
};
