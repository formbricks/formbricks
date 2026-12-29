/**
 * The `code` vocabulary of this API's problem responses: a stable, locale-independent discriminator that
 * clients switch on instead of parsing `detail` (see `parseV3ApiError` in `@/modules/api/lib/v3-client`
 * and `responseToMcpToolResult` in `@/modules/mcp/errors`).
 *
 * This list is the source of truth. `Problem.yml` in the OpenAPI spec publishes the same set, and
 * `problem-codes.test.ts` fails if the two drift — the spec used to be hand-maintained, with nothing
 * checking it against the emitters. Codes are additive: removing or renaming one is a breaking change
 * for every client that branches on it.
 *
 * `invalid_workflow_state` and `workflow_not_executable` are emitted only by `@formbricks/workflows`,
 * which mirrors this vocabulary rather than importing it (it is a leaf package, deliberately
 * dependency-free) and also emits five of the codes above; its own `WORKFLOW_PROBLEM_CODES` is held to
 * this set by a drift test on the same spec file. Named rather than counted: the array is kept sorted by
 * `problem-codes.test.ts`, so any positional claim falsifies itself on the next insertion.
 */
export const V3_PROBLEM_CODES = [
  "ai_features_not_enabled",
  "ai_generated_payload_invalid",
  "ai_instance_not_configured",
  "ai_output_too_long",
  "ai_provider_auth_failed",
  "ai_smart_tools_disabled",
  "bad_gateway",
  "bad_request",
  "brand_kit_availability_in_use",
  "brand_kit_changed",
  "brand_kit_image_location",
  "brand_kit_images_plan_required",
  "brand_kit_in_use",
  "brand_kit_limit_reached",
  "brand_kit_name_required",
  "brand_kit_name_taken",
  "brand_kits_plan_required",
  "chart_in_use",
  "conflict",
  "contact_attribute_key_in_use",
  "contact_attribute_key_taken",
  "contact_attribute_value_taken",
  "contact_directory_archive_has_workspaces",
  "contact_directory_archived",
  "contact_directory_name_taken",
  "contact_directory_workspace_has_targeted_surveys",
  "contact_directory_workspace_in_other_directory",
  "contact_directory_workspace_not_movable",
  "contact_in_shared_directory",
  "creatives_not_entitled",
  "custom_css_plan_required",
  "dashboard_access_plan_required",
  "dashboards_plan_required",
  "distribution_archived",
  "distribution_has_responses",
  "distribution_slug_taken",
  "forbidden",
  "internal_server_error",
  "invalid_distribution_state",
  "invalid_invite_state",
  "invalid_workflow_state",
  "member_attribute_key_in_use",
  "member_attributes_plan_required",
  "not_authenticated",
  "not_found",
  "payload_too_large",
  "popup_has_linked_creatives",
  "pretty_urls_not_available",
  "projection_pending",
  "segment_in_use",
  "segment_title_taken",
  "service_unavailable",
  "spam_protection_not_enabled",
  "stored_survey_invalid",
  "survey_archived",
  "survey_collaborator_limit_reached",
  "survey_collaborators_refused",
  "survey_has_linked_creatives",
  "survey_link_not_removable",
  "survey_not_workspace_visible",
  "survey_visibility_changed",
  "too_many_requests",
  "unprocessable_content",
  "unsupported_media_type",
  "visibility_blocked_by_connections",
  "visibility_change_not_allowed",
  "visibility_not_enabled",
  "workflow_not_executable",
  "workspace_survey_limit_reached",
] as const;

export type V3ProblemCode = (typeof V3_PROBLEM_CODES)[number];

/**
 * Codes emitted only by internal routes (`app/api/internal` and the older `app/api/(internal)` group),
 * which reuse these RFC 9457 helpers but are session-only and carry no published contract.
 *
 * Kept apart from `V3_PROBLEM_CODES` rather than folded into it, because that list is held to
 * `Problem.yml` by exact equality in both directions: adding an internal code there would publish, to
 * every public client, a discriminator no public operation can ever return — which is the same defect
 * as an undocumented code, pointing the other way. `problem-codes.test.ts` asserts the two sets stay
 * disjoint and that none of these reaches the spec.
 */
export const INTERNAL_PROBLEM_CODES = [
  "ai_translation_batch_too_large",
  "attachment_export_empty",
  "attachment_export_expired",
  "attachment_export_filter_conflict",
  "attachment_export_not_ready",
  "attachment_export_too_large",
  "attachment_export_unavailable",
  "capacity_reached",
  "concurrency_limit_reached",
  "contact_directory_name_required",
  "formbricks_file_invalid",
  "formbricks_file_too_new",
  "idempotency_key_in_use",
  "idempotency_key_reused",
  "mcp_grant_beyond_scopes",
  "mcp_grant_changed",
  "mcp_grant_invalid",
  "mcp_grant_not_saved",
  "mcp_grant_selection_unavailable",
  "member_in_other_organizations",
  "retention_exemption_exists",
  "retention_exemption_not_active",
  "retention_export_too_large",
  "survey_active",
  "translations_file_from_another_survey",
  "translations_file_invalid",
  "translations_file_is_survey_export",
  "translations_file_not_recognized",
  "translations_workbook_elsewhere",
  "two_factor_already_enabled",
  "two_factor_backup_codes_unavailable",
  "two_factor_change_in_progress",
  "two_factor_confirmation_incomplete",
  "two_factor_confirmation_unknown",
  "two_factor_not_enabled",
  "two_factor_setup_not_started",
  "two_factor_unreadable",
] as const;

export type InternalProblemCode = (typeof INTERNAL_PROBLEM_CODES)[number];

/**
 * What the shared helpers accept. A public v3 route should only ever pass a `V3ProblemCode`; the union
 * exists so an internal route can reuse the same helpers without widening the field back to `string`.
 */
export type ProblemCode = V3ProblemCode | InternalProblemCode;

const V3_PROBLEM_CODE_SET = new Set<V3ProblemCode>(V3_PROBLEM_CODES);

export function isV3ProblemCode(value: unknown): value is V3ProblemCode {
  return typeof value === "string" && V3_PROBLEM_CODE_SET.has(value as V3ProblemCode);
}

export const INVALID_PARAM_CODES = [
  "dangling_reference",
  "document_limit_exceeded",
  "duplicate_identifier",
  "duplicate_locale",
  "excel_export_other_survey",
  "file_limit_exceeded",
  "file_type_unsupported",
  "file_unreadable",
  "forbidden_identifier",
  "immutable_answer_code",
  "immutable_date_format",
  "immutable_identifier",
  "immutable_option_deletion",
  "immutable_option_text",
  "immutable_question_code",
  "immutable_question_type",
  "invalid_locale",
  "invalid_reference",
  "limit_exceeded",
  "misordered_reference",
  "missing_required_field",
  "missing_translation",
  "qsf_limit_exceeded",
  "qsf_not_recognized",
  "read_only_field",
  "reused_option_text",
  "unsupported_field",
  "unsupported_locale",
] as const;

export type InvalidParamCode = (typeof INVALID_PARAM_CODES)[number];

const INVALID_PARAM_CODE_SET = new Set<InvalidParamCode>(INVALID_PARAM_CODES);

export function isInvalidParamCode(value: unknown): value is InvalidParamCode {
  return typeof value === "string" && INVALID_PARAM_CODE_SET.has(value as InvalidParamCode);
}
