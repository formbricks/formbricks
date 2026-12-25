import type { TDeclaredGate, TScopeGate } from "./tool-permission-expectations";

// ENG-8496: the preview link tools, on the Surveys permission, before and after permissions alike.
export const PREVIEW_LINK_SCOPES_BEFORE_PERMISSIONS: Record<string, TScopeGate> = {
  get_survey_preview_link: ["surveys:read"],
  set_survey_preview_link: ["surveys:write"],
  reset_survey_preview_link: ["surveys:write"],
};

export const PREVIEW_LINK_DECLARED_PERMISSIONS: Record<string, TDeclaredGate> = {
  get_survey_preview_link: ["surveys:read"],
  set_survey_preview_link: ["surveys:write"],
  reset_survey_preview_link: ["surveys:write"],
};
