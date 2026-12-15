import { zGenerateTaxonomyRequest } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { generateV3Taxonomy } from "../lib/generation-operation";

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "created",
  targetType: "taxonomyTopic",
  schemas: { body: zGenerateTaxonomyRequest },
  handler: ({ parsedInput, ...context }) => generateV3Taxonomy({ ...context, body: parsedInput.body }),
});
