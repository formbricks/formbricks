import { z } from "zod";

const ZListMeta = z.object({
  total: z.number().optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

/** A list response. `meta` documents the shared paging fields, overridden or extended by `metaShape`. */
export function responseWithMetaSchema<T extends z.ZodType>(contentSchema: T, metaShape: z.ZodRawShape = {}) {
  return z.object({
    data: z.array(contentSchema).optional(),
    meta: ZListMeta.extend(metaShape).optional(),
  });
}

/** A single-resource response wrapped in the shared `{ data, meta }` envelope. */
export function responseSchema<T extends z.ZodType>(contentSchema: T) {
  return z.object({
    data: contentSchema,
    meta: ZListMeta.optional(),
  });
}

// We use the partial method to make all properties optional so we don't show the response fields as required in the OpenAPI documentation
export function makePartialSchema<T extends z.ZodObject>(schema: T) {
  return schema.partial();
}
