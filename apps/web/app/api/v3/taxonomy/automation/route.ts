import { zGetTaxonomyAutomationV3Query, zUpdateTaxonomyAutomationRequest } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getV3TaxonomyAutomation, updateV3TaxonomyAutomation } from "../lib/automation-operations";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { query: zGetTaxonomyAutomationV3Query.strict() },
  handler: ({ parsedInput, ...context }) => getV3TaxonomyAutomation({ ...context, ...parsedInput.query }),
});
export const PATCH = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "taxonomyTopic",
  schemas: { body: zUpdateTaxonomyAutomationRequest },
  handler: ({ parsedInput, ...context }) =>
    updateV3TaxonomyAutomation({ ...context, body: parsedInput.body }),
});
