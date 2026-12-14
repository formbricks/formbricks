import { zGetTaxonomyJobV3Path, zGetTaxonomyJobV3Query } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getV3TaxonomyJob } from "../../lib/job-operations";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: zGetTaxonomyJobV3Path.strict(), query: zGetTaxonomyJobV3Query.strict() },
  handler: ({ parsedInput, ...context }) =>
    getV3TaxonomyJob({ ...context, ...parsedInput.query, ...parsedInput.params }),
});
