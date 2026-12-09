import {
  zGetFeedbackRecordTopicAssignmentsV3Path,
  zGetFeedbackRecordTopicAssignmentsV3Query,
} from "@formbricks/api-v3-schemas";

export const ZTopicAssignmentParams = zGetFeedbackRecordTopicAssignmentsV3Path.strict();
export const ZTopicAssignmentQuery = zGetFeedbackRecordTopicAssignmentsV3Query.strict();
export const ZTopicAssignmentInput = ZTopicAssignmentQuery.extend(ZTopicAssignmentParams.shape);
