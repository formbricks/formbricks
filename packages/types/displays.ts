import { z } from "zod";
import { ZId } from "./common";

export const ZDisplay = z.object({
  id: z.cuid2(),
  createdAt: z.date(),
  updatedAt: z.date(),
  // eslint-disable-next-line typescript/no-deprecated -- these ids are Prisma cuid()s (CUID v1), so z.cuid2() would reject them
  contactId: z.cuid().nullable(),
  // eslint-disable-next-line typescript/no-deprecated -- these ids are Prisma cuid()s (CUID v1), so z.cuid2() would reject them
  surveyId: z.cuid(),
});

export type TDisplay = z.infer<typeof ZDisplay>;

/** The longest `source` a display keeps; a network name is far shorter. */
export const DISPLAY_SOURCE_MAX_LENGTH = 100;

export const ZDisplayCreateInput = z.object({
  workspaceId: z.cuid2(),
  surveyId: z.cuid2(),
  userId: z
    .string()
    .max(255, {
      error: "User ID cannot exceed 255 characters",
    })
    .optional(),
  responseId: z.cuid2().optional(),
  /**
   * The creative whose click opened the survey. Kept only when the creative is in the
   * workspace and its Destination is this survey; otherwise the display is created without it.
   */
  // A malformed one (another id format, a wrong type) is dropped, never a 400: attribution must not
  // cost a display, whichever SDK sent it.
  creativeId: ZId.optional().catch(undefined),
  /**
   * The distribution whose link showed the survey (ADR 0113). Unlike the creative, a malformed one is a 400,
   * and one that isn't an Active distribution of this survey is refused: it decides whether the link is open.
   */
  distributionId: ZId.optional(),
  /**
   * The `source` link parameter of the link that showed the survey: a Social post's network. Kept only with
   * a distribution. Like the creative, one that is too long or not a string is dropped, never a 400.
   */
  source: z.string().trim().min(1).max(DISPLAY_SOURCE_MAX_LENGTH).optional().catch(undefined),
});

export type TDisplayCreateInput = z.infer<typeof ZDisplayCreateInput>;

export const ZDisplayFilters = z.object({
  createdAt: z
    .object({
      min: z.date().optional(),
      max: z.date().optional(),
    })
    .optional(),
  responseIds: z.array(z.cuid2()).optional(),
});

export type TDisplayFilters = z.infer<typeof ZDisplayFilters>;

export const ZDisplayWithContact = z.object({
  id: z.cuid2(),
  createdAt: z.date(),
  surveyId: z.string(),
  contact: z
    .object({
      id: z.string(),
      attributes: z.record(z.string(), z.string()),
      /** The workspace no longer reaches this contact (another contact directory, or none): no attributes. */
      unavailable: z.boolean().optional(),
    })
    .nullable(),
});

export type TDisplayWithContact = z.infer<typeof ZDisplayWithContact>;
