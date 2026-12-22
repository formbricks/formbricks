import { z } from "zod";
import {
  type TBaseFilters,
  ZRedactedSegmentFilters,
  ZSegmentCreateInput,
  requireAtLeastOneSegmentFilter,
} from "@formbricks/types/segment";
import { ZStoredText } from "@/app/api/internal/lib/stored-text";
import {
  SEGMENT_DESCRIPTION_MAX_LENGTH,
  SEGMENT_TITLE_MAX_LENGTH,
  checkSegmentFilters,
} from "@/app/api/internal/segments/schemas";

/**
 * The request schemas of the v3 single-segment routes (`POST …/segments`, `GET`, `PATCH` and `DELETE
 * …/segments/{segmentId}`, ENG-7746). Hand-typed, like the segment list: a segment's filter tree is
 * recursive, which the schema generator refuses (`api-v3-schema-generation.mdx`), so these hold to the
 * contract through `write-schemas.test.ts`, which parses its examples.
 *
 * The filter tree is the shared `ZSegmentFilters`, as the app's segment routes and the survey targeting
 * parse it (tree bounds, per-filter rules, at least one filter), with every free-form field capped by the
 * same walk as the app's (`checkSegmentFilters`). Unknown keys answer 400 at every level: at the top by
 * the strict body, inside the filter tree by comparing the request's tree with what the shared schema kept
 * ({@link strictFilterTree}). The shared schema itself stays non-strict, since stored rows parse through
 * it. Title and description are capped and refuse U+0000.
 *
 * What needs the directory (an attribute key or a nested segment that isn't the directory's, a survey the
 * caller can't use, a title another segment holds) is checked by the operations: 422 or 409.
 */

export const ZV3SegmentIdParams = z.strictObject({
  contactDirectoryId: z.cuid2(),
  segmentId: z.cuid2(),
});
export type TV3SegmentIdParams = z.infer<typeof ZV3SegmentIdParams>;

const ZTitle = ZStoredText(SEGMENT_TITLE_MAX_LENGTH).refine((title) => title.trim().length > 0, {
  error: "A segment needs a title",
});
const ZDescription = ZStoredText(SEGMENT_DESCRIPTION_MAX_LENGTH).nullable();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One node of the walk, with the path that names it in the request. */
type TPendingPair = { raw: unknown; parsed: unknown; path: PropertyKey[] };
type TStrippedKeys = { path: PropertyKey[]; keys: string[] };

/** One step of {@link findStrippedKeys}: the keys `pair` lost, and its children queued. */
const comparePair = ({ raw, parsed, path }: TPendingPair, pending: TPendingPair[]): TStrippedKeys | null => {
  if (Array.isArray(raw) && Array.isArray(parsed)) {
    raw.forEach((item, index) => pending.push({ raw: item, parsed: parsed[index], path: [...path, index] }));
    return null;
  }
  if (!isPlainObject(raw) || !isPlainObject(parsed)) return null;
  const keys: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (Object.hasOwn(parsed, key)) pending.push({ raw: value, parsed: parsed[key], path: [...path, key] });
    else keys.push(key);
  }
  return keys.length > 0 ? { path, keys } : null;
};

/**
 * Every object of the request's tree holding a key the parsed tree doesn't: the keys the non-strict shared
 * schema stripped, with the object's path. Walks the two trees side by side; a branch the parse reshaped
 * (a union picked another variant) is compared as far as both still are objects or arrays. Iterative,
 * though the tree is already bounded (`getSegmentFilterTreeBoundsViolation`) by the parse that ran first.
 */
const findStrippedKeys = (raw: unknown, parsed: unknown): TStrippedKeys[] => {
  const found: TStrippedKeys[] = [];
  const pending: TPendingPair[] = [{ raw, parsed, path: [] }];
  let entry = pending.pop();
  while (entry) {
    const stripped = comparePair(entry, pending);
    if (stripped) found.push(stripped);
    entry = pending.pop();
  }
  return found;
};

const unrecognizedKeysMessage = (keys: string[]): string => {
  const quoted = keys.map((key) => `"${key}"`).join(", ");
  return `Unrecognized key${keys.length > 1 ? "s" : ""}: ${quoted}`;
};

/**
 * ENG-7746: the shared filter-tree schema, strict at every nesting level for v3 input. `ZSegmentFilters`
 * strips unknown keys inside a filter (stored rows parse through it, so it can't turn strict), and its
 * recursive shape can't be rebuilt strict; so the request's tree is parsed with it, then compared with
 * what it kept, and each stripped key answers 400 `unrecognized_keys` at its object's path.
 */
const strictFilterTree = <TSchema extends z.ZodType<TBaseFilters>>(schema: TSchema) =>
  z.unknown().transform((raw, ctx): TBaseFilters => {
    const result = schema.safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }
    const stripped = findStrippedKeys(raw, result.data);
    if (stripped.length === 0) return result.data;
    for (const { path, keys } of stripped) {
      ctx.addIssue({
        code: "unrecognized_keys",
        keys,
        path,
        message: unrecognizedKeysMessage(keys),
      });
    }
    return z.NEVER;
  });

export const ZV3CreateSegmentBody = z
  .strictObject({
    title: ZTitle,
    description: ZDescription.optional(),
    filters: strictFilterTree(ZSegmentCreateInput.shape.filters),
  })
  .superRefine((body, ctx) => checkSegmentFilters(body.filters, ctx));
export type TV3CreateSegmentBody = z.infer<typeof ZV3CreateSegmentBody>;

export const ZV3PatchSegmentBody = z
  .strictObject({
    title: ZTitle.optional(),
    description: ZDescription.optional(),
    // ENG-7539: a `specific` survey-interaction filter may come back with no survey id, as a filter whose
    // surveys are all hidden from the caller reads. The operation keeps it only when it is such a stored
    // filter (it puts the hidden ids back), then validates the tree with `ZSegmentFilters`: any other
    // empty `specific` filter answers 422.
    filters: strictFilterTree(requireAtLeastOneSegmentFilter(ZRedactedSegmentFilters)).optional(),
    expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.filters) checkSegmentFilters(body.filters, ctx);
  });
export type TV3PatchSegmentBody = z.infer<typeof ZV3PatchSegmentBody>;
