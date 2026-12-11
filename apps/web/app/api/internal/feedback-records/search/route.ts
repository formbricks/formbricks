import { z } from "zod";
import { searchV3FeedbackRecords } from "@/app/api/v3/feedbackRecords/lib/operations";
import { ZV3FeedbackRecordSearchFilters } from "@/app/api/v3/feedbackRecords/lib/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

const body = ZV3FeedbackRecordSearchFilters.strict().extend({ workspaceId: z.cuid2(), datasetId: z.cuid2() });

/** The app and MCP use the same currently authorized search; a Topic tree is never a prerequisite. */
export const POST = withV3ApiWrapper({
  auth: "session",
  schemas: { body },
  handler: ({ parsedInput, ...context }) => searchV3FeedbackRecords({ ...context, ...parsedInput.body }),
});
