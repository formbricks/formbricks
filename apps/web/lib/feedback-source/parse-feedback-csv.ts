import { parse } from "csv-parse/sync";
import type { TFunction } from "i18next";
import { z } from "zod";
import {
  type TFeedbackCSVData,
  getTranslatedFeedbackSourceError,
  validateCsvRows,
} from "@/modules/ee/unify-feedback/sources/types";

// A short record omits keys, so keep the original header for validation and mapping.
export const parseFeedbackCsv = (csv: string): TFeedbackCSVData => {
  let headers: string[] = [];
  const rows = parse<Record<string, string>>(csv, {
    columns: (header) => {
      // csv-parse keeps the last value for repeated names. Skip earlier occurrences
      // so they cannot mask a missing final cell.
      const lastIndex = new Map(header.map((name, index) => [name, index]));
      headers = [...lastIndex.keys()];
      return header.map((name, index) => (lastIndex.get(name) === index ? name : false));
    },
    relax_column_count: true,
    skip_empty_lines: true,
  });
  return { headers, rows };
};

export const createFeedbackCSVDataSchema = (t: TFunction) =>
  z
    .string()
    .transform(parseFeedbackCsv)
    .superRefine((data, ctx) => {
      const issue = validateCsvRows(data);
      if (issue) {
        const { code, ...values } = issue;
        ctx.addIssue({
          code: "custom",
          message: getTranslatedFeedbackSourceError(code, t, values),
        });
      }
    });
