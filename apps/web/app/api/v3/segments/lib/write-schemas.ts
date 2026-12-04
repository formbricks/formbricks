import { z } from "zod";
import { ZSegmentCreateInput, ZSegmentUpdateInput } from "@formbricks/types/segment";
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
 * same walk as the app's (`checkSegmentFilters`). Unknown keys answer 400 at the top level; inside a
 * filter they are stripped, as the survey targeting does, since the recursive schema can't be rebuilt
 * strict. Title and description are capped and refuse U+0000.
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

export const ZV3CreateSegmentBody = z
  .strictObject({
    title: ZTitle,
    description: ZDescription.optional(),
    filters: ZSegmentCreateInput.shape.filters,
  })
  .superRefine((body, ctx) => checkSegmentFilters(body.filters, ctx));
export type TV3CreateSegmentBody = z.infer<typeof ZV3CreateSegmentBody>;

export const ZV3PatchSegmentBody = z
  .strictObject({
    title: ZTitle.optional(),
    description: ZDescription.optional(),
    filters: ZSegmentUpdateInput.shape.filters,
    expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.filters) checkSegmentFilters(body.filters, ctx);
  });
export type TV3PatchSegmentBody = z.infer<typeof ZV3PatchSegmentBody>;
