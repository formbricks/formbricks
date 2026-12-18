import { z } from "zod";
import { ZResponse } from "@formbricks/database/zod/responses";
import { ZResponseMeta } from "@formbricks/types/response-meta";
import { RESPONSE_COUNT_CAP_LABEL } from "@/lib/response/count-cap";
import { ZGetFilter } from "@/modules/api/v2/types/api-filter";

export const ZGetResponsesFilter = ZGetFilter.extend({
  surveyId: z.cuid2().optional(),
  contactId: z.string().optional(),
  precision: z
    .enum(["capped", "exact"])
    .optional()
    .prefault("capped")
    .describe(
      `How \`meta.total\` is counted. \`capped\` stops at ${RESPONSE_COUNT_CAP_LABEL} and sets \`meta.totalRelation\` to \`gte\` when it gets there. \`exact\` always counts every match and requires \`surveyId\` or \`contactId\`.`
    ),
})
  .refine(
    (data) => {
      if (data.startDate && data.endDate && data.startDate > data.endDate) {
        return false;
      }
      return true;
    },
    {
      message: "startDate must be before endDate",
    }
  )
  // An exact count is a plain `count(*)` on the largest table, bounded by nothing but the scope. Anchored
  // to a survey or a contact it is bounded by that; across every workspace a key can read it is not.
  // Truthiness, not `!== undefined`: `getResponsesQuery` skips an empty id, so `contactId=` anchors nothing.
  .refine((data) => data.precision !== "exact" || Boolean(data.surveyId) || Boolean(data.contactId), {
    message: "precision=exact requires surveyId or contactId",
    path: ["precision"],
  });

export type TGetResponsesFilter = z.infer<typeof ZGetResponsesFilter>;

/**
 * A stored response as the API returns it. Writes go through `ZResponseInput`; reads return rows written
 * by every ingest path, so `endingId` and `meta` take the stored shape rather than the stricter write one.
 */
export const ZResponseOutput = ZResponse.extend({
  endingId: z.string().nullable().describe("The ID of the ending"),
  // Loose: reads return the stored Json column as it is, and older rows may carry keys the schema has since lost.
  // oxlint-disable-next-line formbricks/no-loose-schema -- documents a read for OpenAPI only; never parses a write
  meta: ZResponseMeta.loose().describe("The meta data of the response"),
});

export const ZResponseInput = ZResponse.pick({
  createdAt: true,
  updatedAt: true,
  surveyId: true,
  displayId: true,
  singleUseId: true,
  finished: true,
  endingId: true,
  language: true,
  data: true,
  variables: true,
  ttc: true,
  meta: true,
})
  .partial({
    displayId: true,
    singleUseId: true,
    endingId: true,
    language: true,
    variables: true,
    ttc: true,
    meta: true,
    createdAt: true,
    updatedAt: true,
  })
  .extend({
    userId: z.string().optional(),
  });

export type TResponseInput = z.infer<typeof ZResponseInput>;
