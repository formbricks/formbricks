import { z } from "zod";
import {
  DEFAULT_FILTER_VALUES_LIMIT,
  MAX_FILTER_VALUES_LIMIT,
  MAX_FILTER_VALUES_PROPERTY_LENGTH,
  MAX_FILTER_VALUES_SEARCH_LENGTH,
} from "@/lib/response/filter-values";
import { zPostgresText } from "@/lib/utils/postgres-text";

/**
 * `?property=&search=&limit=`: one page of the values the survey's responses hold for one
 * filter property, such as `property=meta.country&search=ger`.
 */
export const ZResponseFilterValuesQuery = z
  .object({
    property: zPostgresText().min(1).max(MAX_FILTER_VALUES_PROPERTY_LENGTH),
    search: zPostgresText().trim().max(MAX_FILTER_VALUES_SEARCH_LENGTH).default(""),
    limit: z.coerce.number().int().min(1).max(MAX_FILTER_VALUES_LIMIT).default(DEFAULT_FILTER_VALUES_LIMIT),
  })
  .strict();
