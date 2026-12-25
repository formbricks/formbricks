/**
 * The v3 resources whose schemas are generated, keyed by OpenAPI tag, with the operations each tag
 * must contain.
 *
 * Generation is scoped to these tags so an edit elsewhere in the contract can never break this
 * pipeline, and the generated module only carries the operations and components of resources that
 * have opted in. Adopting a resource means adding its tag here — see
 * `docs/development/technical-handbook/api-v3-schema-generation.mdx`.
 *
 * The operation list is exact on purpose. Renaming the tag or an operationId in the spec would otherwise
 * shrink the scope silently, and the freshness check would happily compare one empty file to another.
 */
export const ADOPTED_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  "V3 Taxonomy": [
    "generateTaxonomyV3",
    "getTaxonomyAutomationV3",
    "updateTaxonomyAutomationV3",
    "getTaxonomyWeeklyAdditionsV3",
    "getTaxonomyJobV3",
    "resumeTaxonomyJobV3",
    "refreshTaxonomyV3",
    "getFeedbackRecordTopicAssignmentsV3",
    "getTaxonomyTopicsV3",
    "createTaxonomyTopicV3",
    "renameTaxonomyTopicV3",
    "moveTaxonomyTopicV3",
    "mergeTaxonomyTopicV3",
    "removeTaxonomyTopicV3",
  ],
  "V3 Knowledge Graphs": [
    "previewKnowledgeGraphAssignmentGroupV3",
    "reassignKnowledgeGraphAssignmentGroupV3",
    "listKnowledgeGraphsV3",
    "createKnowledgeGraphV3",
    "getKnowledgeGraphV3",
    "updateKnowledgeGraphV3",
    "getKnowledgeGraphArchiveImpactV3",
    "archiveKnowledgeGraphV3",
  ],
  "V3 Creatives": [
    "getCreativesV3",
    "createCreativeV3",
    "getCreativeV3",
    "patchCreativeV3",
    "deleteCreativeV3",
    "archiveCreativeV3",
    "restoreCreativeV3",
    "duplicateCreativeV3",
    "getCreativeStatsV3",
    "pauseCreativesV3",
  ],
  "V3 Responses": [
    "getResponsesV3",
    "createResponseV3",
    "countResponsesV3",
    "validateResponseV3",
    "batchDeleteResponsesV3",
    "batchSetResponsesOutcomeV3",
    "getResponseV3",
    "updateResponseV3",
    "deleteResponseV3",
  ],
  "V3 Contact Directories": [
    "listContactDirectoriesV3",
    "getContactDirectoryV3",
    "createContactDirectoryV3",
    "patchContactDirectoryV3",
    "archiveContactDirectoryV3",
    "restoreContactDirectoryV3",
    "linkContactDirectoryWorkspaceV3",
    "unlinkContactDirectoryWorkspaceV3",
    "listContactDirectoryTargetedSurveysV3",
  ],
  "V3 Contacts": [
    "listContactsV3",
    "listContactAttributeValuesV3",
    "createContactV3",
    "bulkUpsertContactsV3",
    "getContactV3",
    "patchContactV3",
    "deleteContactV3",
  ],
  "V3 Contact Attribute Keys": [
    "listContactAttributeKeysV3",
    "createContactAttributeKeyV3",
    "getContactAttributeKeyV3",
    "patchContactAttributeKeyV3",
    "deleteContactAttributeKeyV3",
  ],
  "V3 Distributions": [
    "getSurveyDistributionsV3",
    "createSurveyDistributionV3",
    "getSurveyDistributionV3",
    "updateSurveyDistributionV3",
    "deleteSurveyDistributionV3",
    "publishSurveyDistributionV3",
    "pauseSurveyDistributionV3",
    "resumeSurveyDistributionV3",
    "archiveSurveyDistributionV3",
    "unarchiveSurveyDistributionV3",
  ],
  "V3 Survey Invites": [
    "getSurveyInvitesV3",
    "createSurveyInvitesV3",
    "getSurveyInviteV3",
    "updateSurveyInviteV3",
    "deleteSurveyInviteV3",
    "revokeSurveyInviteV3",
  ],
  "V3 Survey Preview Links": [
    "getSurveyPreviewLinkV3",
    "updateSurveyPreviewLinkV3",
    "resetSurveyPreviewLinkV3",
  ],
};
