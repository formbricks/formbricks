import type { TDeclaredGate, TScopeGate } from "./tool-permission-expectations";

// ENG-8345: the distribution tools, on the Surveys permission, before and after permissions alike.
export const DISTRIBUTION_SCOPES_BEFORE_PERMISSIONS: Record<string, TScopeGate> = {
  list_survey_distributions: ["surveys:read"],
  get_survey_distribution: ["surveys:read"],
  create_survey_distribution: ["surveys:write"],
  update_survey_distribution: ["surveys:write"],
  publish_survey_distribution: ["surveys:write"],
  pause_survey_distribution: ["surveys:write"],
  resume_survey_distribution: ["surveys:write"],
  archive_survey_distribution: ["surveys:write"],
  unarchive_survey_distribution: ["surveys:write"],
  delete_survey_distribution: ["surveys:write"],
};

export const DISTRIBUTION_DECLARED_PERMISSIONS: Record<string, TDeclaredGate> = {
  list_survey_distributions: ["surveys:read"],
  get_survey_distribution: ["surveys:read"],
  create_survey_distribution: ["surveys:write"],
  update_survey_distribution: ["surveys:write"],
  publish_survey_distribution: ["surveys:write"],
  pause_survey_distribution: ["surveys:write"],
  resume_survey_distribution: ["surveys:write"],
  archive_survey_distribution: ["surveys:write"],
  unarchive_survey_distribution: ["surveys:write"],
  delete_survey_distribution: ["surveys:write"],
};
