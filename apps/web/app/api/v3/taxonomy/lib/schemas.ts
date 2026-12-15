import {
  zCreateTaxonomyTopicRequest,
  zGetFeedbackRecordTopicAssignmentsV3Path,
  zGetFeedbackRecordTopicAssignmentsV3Query,
  zGetTaxonomyTopicsV3Query,
  zMergeTaxonomyTopicRequest,
  zMoveTaxonomyTopicRequest,
  zRemoveTaxonomyTopicRequest,
  zRenameTaxonomyTopicRequest,
  zRenameTaxonomyTopicV3Path,
} from "@formbricks/api-v3-schemas";

export const ZTopicAssignmentParams = zGetFeedbackRecordTopicAssignmentsV3Path.strict();
export const ZTopicAssignmentQuery = zGetFeedbackRecordTopicAssignmentsV3Query.strict();
export const ZTopicAssignmentInput = ZTopicAssignmentQuery.extend(ZTopicAssignmentParams.shape);

export const ZTopicTreeQuery = zGetTaxonomyTopicsV3Query.strict();
export const ZCreateTopicBody = zCreateTaxonomyTopicRequest;

export const ZRenameTopicBody = zRenameTaxonomyTopicRequest;
export const ZTopicParams = zRenameTaxonomyTopicV3Path.strict();

export const ZMoveTopicBody = zMoveTaxonomyTopicRequest;

export const ZMergeTopicBody = zMergeTaxonomyTopicRequest;

export const ZRemoveTopicBody = zRemoveTaxonomyTopicRequest;
