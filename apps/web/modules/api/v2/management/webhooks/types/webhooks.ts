import { z } from "zod";
import { ZWebhook } from "@formbricks/database/zod/webhooks";
import { ZGetFilter } from "@/modules/api/v2/types/api-filter";
import {
  refineWorkspaceIdOrAlias,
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
    workspaceId: z
      .cuid2()
      .optional()
      .describe(
        "The ID of the Workspace. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present."
      ),
    environmentId: z.cuid2().optional().meta({
      deprecated: true,
      description:
        "Deprecated alias for workspaceId. Provide either workspaceId or environmentId; workspaceId takes precedence when both are present.",
    }),
  })
  .superRefine(refineWorkspaceIdOrAlias)
  .meta(workspaceIdOrAliasOpenApiMeta);

export type TWebhookCreateInput = z.infer<typeof ZWebhookCreateInput>;
