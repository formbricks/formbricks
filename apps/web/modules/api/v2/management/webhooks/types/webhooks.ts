import { z } from "zod";
import { ZWebhook } from "@formbricks/database/zod/webhooks";
import { ZGetFilter } from "@/modules/api/v2/types/api-filter";
import {
  refineWorkspaceIdOrAlias,
  workspaceIdOrAliasFields,
  workspaceIdOrAliasOpenApiMeta,
} from "@/modules/api/v2/types/workspace-id-alias";

export const ZGetWebhooksFilter = ZGetFilter.extend({
  surveyIds: z.array(z.cuid2()).optional(),
}).refine(
  (data) => {
    if (data.startDate && data.endDate && data.startDate > data.endDate) {
      return false;
    }
    return true;
  },
  {
    message: "startDate must be before endDate",
  }
);

export type TGetWebhooksFilter = z.infer<typeof ZGetWebhooksFilter>;

export const ZWebhookInput = ZWebhook.pick({
  name: true,
  url: true,
  source: true,
  workspaceId: true,
  triggers: true,
  surveyIds: true,
});

export type TWebhookInput = z.infer<typeof ZWebhookInput>;

export const ZWebhookCreateInput = ZWebhook.pick({
  name: true,
  url: true,
  source: true,
  triggers: true,
  surveyIds: true,
})
  .extend({
    ...workspaceIdOrAliasFields,
  })
  .superRefine(refineWorkspaceIdOrAlias)
  .meta(workspaceIdOrAliasOpenApiMeta);

export type TWebhookCreateInput = z.infer<typeof ZWebhookCreateInput>;
