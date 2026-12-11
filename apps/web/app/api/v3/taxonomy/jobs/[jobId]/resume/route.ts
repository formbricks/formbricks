import { zGetTaxonomyJobV3Path, zResumeTaxonomyRequest } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { resumeV3TaxonomyJob } from "../../../lib/job-operations";

export const POST = withV3ApiWrapper({
  auth: "both",
  action: "updated",
  targetType: "taxonomyTopic",
  schemas: { params: zGetTaxonomyJobV3Path.strict(), body: zResumeTaxonomyRequest },
  handler: ({ parsedInput, ...context }) =>
    resumeV3TaxonomyJob({ ...context, ...parsedInput.params, body: parsedInput.body }),
});
