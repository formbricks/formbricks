import { z } from "zod";
import { zGetTaxonomyWeeklyAdditionsV3Query } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getV3TaxonomyWeeklyAdditions } from "../lib/weekly-operations";

// Query strings need coercion; all accepted numeric bounds still come from the generated contract.
const ZQuery = zGetTaxonomyWeeklyAdditionsV3Query.strict().extend({
  limit: z.coerce.number().pipe(zGetTaxonomyWeeklyAdditionsV3Query.shape.limit.unwrap()).optional(),
});
export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { query: ZQuery },
  handler: ({ parsedInput, ...context }) =>
    getV3TaxonomyWeeklyAdditions({ ...context, ...parsedInput.query }),
});
