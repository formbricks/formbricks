import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getV3FeedbackRecordTopicAssignments } from "../../lib/assignment-operations";
import { ZTopicAssignmentParams, ZTopicAssignmentQuery } from "../../lib/schemas";

export const GET = withV3ApiWrapper({
  auth: "both",
  schemas: { params: ZTopicAssignmentParams, query: ZTopicAssignmentQuery },
  handler: ({ parsedInput, ...context }) =>
    getV3FeedbackRecordTopicAssignments({ ...context, ...parsedInput.params, ...parsedInput.query }),
});
