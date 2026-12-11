import { zRefreshTaxonomyRequest } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { refreshV3Taxonomy } from "../lib/job-operations";

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "taxonomyTopic",
  schemas: { body: zRefreshTaxonomyRequest },
  handler: ({ parsedInput, ...context }) => refreshV3Taxonomy({ ...context, body: parsedInput.body }),
});
