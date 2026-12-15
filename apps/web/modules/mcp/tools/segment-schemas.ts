import { z } from "zod";
import { MAX_SEGMENT_FILTERS_PER_TREE } from "@formbricks/types/segment";
import {
  SEGMENT_DESCRIPTION_MAX_LENGTH,
  SEGMENT_TITLE_MAX_LENGTH,
} from "@/app/api/internal/segments/schemas";
import { lengthBoundedArray } from "@/app/api/v3/lib/bounded-array";
import { contactDirectoryIdField } from "./audience-schemas";

/**
 * Input schemas for the segment tools (ENG-7746): read, create and update one shared segment of a contact
 * directory. The v3 segment bodies are hand-typed (a recursive filter tree can't be generated), so these
 * mirror them field for field, and the tools run the operation's own body schema (`write-schemas.ts`) on
 * what they pass on, with every rule of the filter tree. The directory id is authorized by the operation,
 * never trusted.
 */

const segmentIdField = z.cuid2().describe("Segment ID: id from list_segments or create_segment.");

const titleField = z
  .string()
  .min(1)
  .max(SEGMENT_TITLE_MAX_LENGTH)
  .describe("Segment title, unique within the contact directory.");

const descriptionField = z
  .string()
  .max(SEGMENT_DESCRIPTION_MAX_LENGTH)
  .nullable()
  .describe("What the segment is for; null clears it.");

/**
 * The filter tree, as list_segments returns it. Each node is free-form here because the tree is recursive;
 * the operation parses it with the shared segment filter schema and answers 400 or 422 naming the node.
 */
const filtersField = lengthBoundedArray(z.record(z.string(), z.unknown()), {
  min: 1,
  max: MAX_SEGMENT_FILTERS_PER_TREE,
  description:
    'Filter tree, in the shape list_segments returns: [{ id, connector: null | "and" | "or", resource }], where resource is one condition { id, root, qualifier, value } or a nested group (an array of such nodes). Ids are new cuid2 ids. Attribute keys come from list_contact_attribute_keys, nested segments from list_segments.',
});

export const ZMcpGetSegmentInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("the segment belongs to"),
  segmentId: segmentIdField,
});
export type TMcpGetSegmentInput = z.infer<typeof ZMcpGetSegmentInput>;

export const ZMcpCreateSegmentInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("to create the segment in"),
  title: titleField,
  description: descriptionField.optional(),
  filters: filtersField,
});
export type TMcpCreateSegmentInput = z.infer<typeof ZMcpCreateSegmentInput>;

export const ZMcpUpdateSegmentInput = z.strictObject({
  contactDirectoryId: contactDirectoryIdField("the segment belongs to"),
  segmentId: segmentIdField,
  title: titleField.optional(),
  description: descriptionField.optional(),
  filters: filtersField
    .optional()
    .describe(
      "The whole new filter tree, replacing the stored one. Send it back as get_segment returned it, changed where you mean to: survey ids you can't see are kept for you."
    ),
  expectedUpdatedAt: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      "The segment's updatedAt from your last read: the change is refused with 409 if it changed since."
    ),
});
export type TMcpUpdateSegmentInput = z.infer<typeof ZMcpUpdateSegmentInput>;
