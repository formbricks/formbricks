// GENERATED FILE — do not edit. Source of truth: docs/api-v3-reference/src/ (bundled to openapi.yml).
// Regenerate with `pnpm api:v3:schemas`; CI verifies freshness with `pnpm api:v3:schemas:check`.
// Scope: V3 Taxonomy, V3 Knowledge Graphs, V3 Creatives, V3 Responses, V3 Contact Directories, V3 Contacts, V3 Contact Attribute Keys, V3 Distributions, V3 Survey Invites, V3 Survey Preview Links — see packages/api-v3-schemas/scripts/adopted.ts.
import * as z from "zod";

export const zGenerateTaxonomyRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
});

export type GenerateTaxonomyRequestZodType = z.infer<typeof zGenerateTaxonomyRequest>;

/**
 * Durable public processing progress for the authorized Feedback Dataset. Private Start over work is unavailable.
 */
export const zTopicProcessingJob = z.strictObject({
  budget: z.strictObject({
    compute_batch_limit: z.int().gte(1),
    active_compute_milliseconds_limit: z.int().gte(1),
    compute_batches: z.int().gte(0),
    active_compute_milliseconds: z.int().gte(0),
    total_compute_batches: z.int().gte(0),
    total_active_compute_milliseconds: z.int().gte(0),
    resume_count: z.int().gte(0),
  }),
  id: z.uuid(),
  run_id: z.uuid(),
  kind: z.enum(["incoming", "refresh", "weekly", "initial"]),
  state: z.enum(["queued", "running", "completed", "failed", "stale", "incomplete", "unsupported"]),
  phase: z.enum(["discovery", "classification"]),
  discovery_record_count: z.int().gte(0).lte(10000),
  discovery_completed_count: z.int().gte(0).lte(10000),
  discovery_candidate_count: z.int().gte(0),
  tree_id: z.uuid(),
  tree_revision: z.int().gte(1),
  context: z.strictObject({
    graph_id: z.string().nullable(),
    revision: z.int().gte(0),
    configuration_revision: z.int().gte(0),
  }),
  record_count: z.int().gte(0),
  completed_count: z.int().gte(0),
  failed_count: z.int().gte(0),
  excluded_count: z.int().gte(0),
  reason: z.string().max(64).nullable(),
  resumable: z.boolean().optional(),
  cutoff: z.iso.datetime({ offset: true }),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
});

export type TopicProcessingJobZodType = z.infer<typeof zTopicProcessingJob>;

/**
 * Field-level validation error. `name` and `reason` are always intended for humans.
 * Optional machine-readable fields are included when the API can identify the semantic error,
 * especially for survey locale, identifier, and reference validation used by MCP and agent clients.
 *
 */
export const zInvalidParam = z.strictObject({
  name: z.string(),
  reason: z.string(),
  code: z
    .enum([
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
      "missing_required_field",
      "misordered_reference",
      "missing_translation",
      "qsf_limit_exceeded",
      "qsf_not_recognized",
      "read_only_field",
      "reused_option_text",
      "unsupported_field",
      "unsupported_locale",
    ])
    .optional(),
  identifier: z.string().optional(),
  referenceType: z
    .enum(["block", "element", "ending", "hiddenField", "language", "variable", "variableName", "recall"])
    .optional(),
  missingId: z.string().optional(),
  firstUsedAt: z.string().optional(),
  conflictsWith: z.string().optional(),
});

export type InvalidParamZodType = z.infer<typeof zInvalidParam>;

/**
 * RFC 9457 Problem Details for HTTP APIs (`application/problem+json`). Responses typically include a machine-readable `code` field alongside `title`, `status`, `detail`, and `requestId`.
 *
 * Branch on `code`, not on `detail` or `title`: `code` is stable and locale-independent, whereas `detail` is prose that may be reworded. No problem sets `type`, so per RFC 9457 §4.2.1 `title` is always the HTTP reason phrase for `status` and carries no information of its own.
 *
 * Member naming is frozen as published, mixed conventions included (`requestId` alongside `invalid_params` and `details.resource_type`): renaming any of them would break every client that reads them.
 */
export const zProblem = z.object({
  type: z.url().optional(),
  title: z.string(),
  status: z.int(),
  detail: z.string(),
  instance: z.string().optional(),
  code: z
    .enum([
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
    ])
    .optional(),
  requestId: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
  invalid_params: z.array(zInvalidParam).optional(),
});

export type ProblemZodType = z.infer<typeof zProblem>;

export const zTopicAutomation = z.strictObject({
  enabled: z.boolean(),
  updatedAt: z.iso.datetime({ offset: true }).nullable(),
});

export type TopicAutomationZodType = z.infer<typeof zTopicAutomation>;

export const zUpdateTaxonomyAutomationRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  enabled: z.boolean(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).nullable(),
});

export type UpdateTaxonomyAutomationRequestZodType = z.infer<typeof zUpdateTaxonomyAutomationRequest>;

export const zTopicWeeklyAdditions = z.strictObject({
  job_id: z.uuid().nullable(),
  tree_id: z.uuid().nullable(),
  completed_at: z.iso.datetime({ offset: true }).nullable(),
  topics: z
    .array(
      z.strictObject({
        id: z.uuid(),
        label: z.string(),
      })
    )
    .max(100),
  next_after: z.uuid().nullable(),
});

export type TopicWeeklyAdditionsZodType = z.infer<typeof zTopicWeeklyAdditions>;

export const zResumeTaxonomyRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
});

export type ResumeTaxonomyRequestZodType = z.infer<typeof zResumeTaxonomyRequest>;

export const zRefreshTaxonomyRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
  treeId: z.uuid(),
});

export type RefreshTaxonomyRequestZodType = z.infer<typeof zRefreshTaxonomyRequest>;

export const zTopicTreeNode = z.strictObject({
  id: z.uuid(),
  parent_id: z.uuid().nullable(),
  label: z.string(),
  node_type: z.enum(["root", "branch", "leaf"]),
  level: z.int().gte(0).lte(4),
  sort_order: z.int(),
});

export type TopicTreeNodeZodType = z.infer<typeof zTopicTreeNode>;

/**
 * The complete live curated tree as a flat node roster. Parent IDs reconstruct paths; an empty tree still includes its root. No draft tree or answer text is returned.
 */
export const zTopicTree = z.strictObject({
  tree_id: z.uuid(),
  run_id: z.uuid(),
  revision: z.int().gte(1),
  nodes: z.array(zTopicTreeNode).min(1),
});

export type TopicTreeZodType = z.infer<typeof zTopicTree>;

export const zCreateTaxonomyTopicRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  parentId: z.uuid(),
  label: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[^\x00]*$/),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
});

export type CreateTaxonomyTopicRequestZodType = z.infer<typeof zCreateTaxonomyTopicRequest>;

export const zTopicMutation = z.strictObject({
  topic_id: z.uuid(),
  revision: z.int().gte(1),
});

export type TopicMutationZodType = z.infer<typeof zTopicMutation>;

export const zRemoveTaxonomyTopicRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
});

export type RemoveTaxonomyTopicRequestZodType = z.infer<typeof zRemoveTaxonomyTopicRequest>;

export const zRenameTaxonomyTopicRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  label: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[^\x00]*$/),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
});

export type RenameTaxonomyTopicRequestZodType = z.infer<typeof zRenameTaxonomyTopicRequest>;

export const zMoveTaxonomyTopicRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
  parentId: z.uuid(),
});

export type MoveTaxonomyTopicRequestZodType = z.infer<typeof zMoveTaxonomyTopicRequest>;

export const zMergeTaxonomyTopicRequest = z.strictObject({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  expectedRevision: z.int().gte(1),
  mutationId: z.uuid(),
  targetId: z.uuid(),
});

export type MergeTaxonomyTopicRequestZodType = z.infer<typeof zMergeTaxonomyTopicRequest>;

/**
 * Currently visible non-root nodes in root-to-leaf order; empty unless classified.
 */
export const zFeedbackRecordTaxonomyPath = z.array(
  z.strictObject({
    id: z.uuid(),
    label: z.string(),
    level: z.int(),
    node_type: z.enum(["branch", "leaf"]),
  })
);

export type FeedbackRecordTaxonomyPathZodType = z.infer<typeof zFeedbackRecordTaxonomyPath>;

/**
 * All direct matches on the live dataset tree. Multiple assignments are equally valid; ancestors are inferred in each current path.
 */
export const zFeedbackRecordTopicAssignments = z.strictObject({
  status: z.enum([
    "classified",
    "unmatched",
    "pending",
    "failed",
    "incomplete",
    "unsupported",
    "excluded",
    "no_active_taxonomy",
  ]),
  run_id: z.uuid().nullable(),
  tree_revision: z.int().gte(1).nullable(),
  processing_state: z
    .enum(["pending", "completed", "failed", "incomplete", "unsupported", "excluded"])
    .nullable(),
  reason: z.string().nullable(),
  assignments: z.array(
    z.strictObject({
      topic_id: z.uuid(),
      path: zFeedbackRecordTaxonomyPath,
      provenance: z.enum(["legacy", "verified"]),
      evidence: z.array(
        z.strictObject({
          start: z.int().gte(0),
          end: z.int().gte(1),
        })
      ),
      source_hash: z.string().regex(/^[a-f0-9]{64}$/),
      matched_tree_revision: z.int().gte(1).nullable(),
      graph_id: z.string().nullable(),
      context_revision: z.int().gte(0).nullable(),
      provider: z.string().nullable(),
      model: z.string().nullable(),
    })
  ),
});

export type FeedbackRecordTopicAssignmentsZodType = z.infer<typeof zFeedbackRecordTopicAssignments>;

/**
 * "Allow respondents to finish later": a respondent who leaves an unfinished survey can continue it in the same browser or app. Each distribution of a link survey has its own, and an app survey has one in its `distribution` object. Survey invites can always be continued until they expire, whatever this says.
 */
export const zFinishLater = z.strictObject({
  enabled: z.boolean(),
  duration: z.enum(["browserClose", "24h", "1w", "1m"]),
});

export type FinishLaterZodType = z.infer<typeof zFinishLater>;

/**
 * Custom CSS **source** as a caller writes it (ENG-3641). Both keys are required. `light` is base CSS that applies in both appearances; `dark` adds overrides on top of it when the survey renders dark. `null`, an empty string or whitespace means "no CSS" for that field. Source only: compiled output and the processor version are computed by the server on every write, and a request that supplies either is rejected. The combined source is limited to 100 000 UTF-8 bytes for a workspace and 20 000 for a survey; larger CSS is a **422** with error code `source_too_large`.
 */
export const zCustomCssInput = z.strictObject({
  light: z.string().nullable(),
  dark: z.string().nullable(),
});

export type CustomCssInputZodType = z.infer<typeof zCustomCssInput>;

/**
 * The pagination half of a v3 list's `meta`, shared by every paginated collection.
 *
 * Deliberately open, and never an endpoint's `meta` by itself: an endpoint composes it with `allOf` and closes the result with `unevaluatedProperties: false`. A base that closed itself could not be extended — inside an `allOf`, `additionalProperties: false` sees a sibling branch's properties as additional and rejects them. An endpoint that adds nothing still wraps it, so no `meta` anywhere is open.
 *
 * Every field here is `required`. A shared envelope that makes its fields optional is how v3's predecessor stopped honouring its own pagination contract without the schema gate noticing (ENG-2622): `meta: {}` — or no `meta` at all — validated cleanly while the endpoint returned nothing.
 */
export const zListPaginationMeta = z.object({
  limit: z.int().gte(1),
  nextCursor: z.string().nullable(),
});

export type ListPaginationMetaZodType = z.infer<typeof zListPaginationMeta>;

/**
 * Canonical locale code accepted by v3 survey APIs, for example `en-US`, `de-DE`, or `zh-Hans-CN`.
 */
export const zLocaleCode = z.string().regex(/^[a-z]{2}(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/);

export type LocaleCodeZodType = z.infer<typeof zLocaleCode>;

/**
 * The kind of creative, which fixes its `content` and `styling` shape. A `feedbackButton` is a tab on an edge of the page that always opens its Destination; a `banner` is a bar across the top or bottom of the page with a message and an optional button; a `popup` is a dialog in the middle of the page, over a backdrop, built from Sections, that holds one survey or one button. Fixed at creation: it can never change. New values may be added.
 */
export const zCreativeType = z.enum(["feedbackButton", "banner", "popup"]);

export type CreativeTypeZodType = z.infer<typeof zCreativeType>;

/**
 * Only an `active` distribution's link takes responses. A `draft` link shows the survey as not open yet; a `paused` one shows it as paused, and an `archived` one says the link is no longer in use.
 *
 * Moves: publish (`draft` → `active`), pause (`active` → `paused`), resume (`paused` → `active`), archive (`active` or `paused` → `archived`) and unarchive (`archived` → `paused`). A draft is deleted, not archived. The survey's own status still wins: a paused or completed survey stops every distribution.
 *
 */
export const zDistributionStatus = z.enum(["draft", "active", "paused", "archived"]);

export type DistributionStatusZodType = z.infer<typeof zDistributionStatus>;

/**
 * The kind of distribution. Every kind has its own link, `/s/{id}`. Only a `link` holds survey invites and can be set to take answers only from people with an invite. The type can't change after create.
 */
export const zDistributionType = z.enum(["link", "qr_code", "social_post", "website_embed", "email_embed"]);

export type DistributionTypeZodType = z.infer<typeof zDistributionType>;

/**
 * Who may answer through the distribution's own link: `anyone` with the link, or `invite_only`, where the link itself takes no responses and only the Link's invite links do. `invite_only` is for a `link` distribution only.
 */
export const zDistributionAccess = z.enum(["anyone", "invite_only"]);

export type DistributionAccessZodType = z.infer<typeof zDistributionAccess>;

/**
 * Spam protection with reCAPTCHA v3 on this distribution's link. Turning it on needs spam protection on the organization's plan and reCAPTCHA keys on the instance (**403** `spam_protection_not_enabled`).
 */
export const zDistributionRecaptcha = z.strictObject({
  enabled: z.boolean(),
  threshold: z.number().gte(0.1).lte(0.9),
});

export type DistributionRecaptchaZodType = z.infer<typeof zDistributionRecaptcha>;

/**
 * How the distribution's link looks when it is shared (its link preview). `title` and `description` are maps keyed by the survey's language codes, like the survey's own text; a key that isn't one of the survey's languages answers **422**, and the default language's key is required whenever a map is sent. A field left out falls back to the survey's name and description.
 */
export const zDistributionShareCard = z.strictObject({
  title: z.record(z.string(), z.string().max(200)).optional(),
  description: z.record(z.string(), z.string().max(500)).optional(),
  ogImage: z.string().max(2048).optional(),
});

export type DistributionShareCardZodType = z.infer<typeof zDistributionShareCard>;

/**
 * The distribution's numbers since it was made. The Survey link's also count displays, responses and invites stored before distributions existed, and any that name no distribution.
 */
export const zDistributionStats = z.strictObject({
  opens: z.int().gte(0),
  responses: z.int().gte(0),
  completedResponses: z.int().gte(0),
  completionRate: z.number().gte(0),
  invites: z.int().gte(0),
});

export type DistributionStatsZodType = z.infer<typeof zDistributionStats>;

/**
 * One way a link survey is shared, with its own link, settings and numbers. Every link survey has one Survey link (`isSurveyLink`), made with the survey: it keeps the address `/s/{surveyId}`, can be renamed, changed and paused, and can never be archived or deleted.
 *
 * A PIN is never returned: `hasPin` says whether one is set.
 *
 */
export const zDistribution = z.strictObject({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  name: z.string(),
  type: zDistributionType,
  status: zDistributionStatus,
  isSurveyLink: z.boolean(),
  link: z.url(),
  access: zDistributionAccess,
  hasPin: z.boolean(),
  isVerifyEmailEnabled: z.boolean(),
  recaptcha: zDistributionRecaptcha.nullable(),
  finishLater: zFinishLater.nullable(),
  shareCard: zDistributionShareCard,
  slug: z.string().nullable(),
  stats: zDistributionStats,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type DistributionZodType = z.infer<typeof zDistribution>;

/**
 * A list `meta` carrying pagination and the filtered total. `totalCount` is `required` but nullable, gated on the operation's `includeTotalCount` parameter.
 */
export const zCountedListMeta = z.strictObject({
  limit: z.int().gte(1),
  nextCursor: z.string().nullable(),
  totalCount: z.int().gte(0).nullable(),
});

export type CountedListMetaZodType = z.infer<typeof zCountedListMeta>;

/**
 * A new distribution of a link survey. It starts as a `draft`: its link shows the survey as not open yet until it is published. Settings left out take their defaults: anyone may answer, no PIN, no email verification, no reCAPTCHA, respondents can finish later for one week, the survey's own share card, no pretty URL.
 *
 */
export const zCreateDistributionRequest = z.strictObject({
  name: z.string().min(1).max(100),
  type: zDistributionType,
  access: zDistributionAccess.optional(),
  pin: z
    .string()
    .regex(/^[0-9]{4}$/)
    .nullish(),
  isVerifyEmailEnabled: z.boolean().optional(),
  recaptcha: zDistributionRecaptcha.nullish(),
  finishLater: zFinishLater.nullish(),
  shareCard: zDistributionShareCard.optional(),
  slug: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9-]+$/)
    .nullish(),
});

export type CreateDistributionRequestZodType = z.infer<typeof zCreateDistributionRequest>;

/**
 * What to change; a field left out stays as it is, and `shareCard` is replaced as a whole. Changes to an active distribution apply to its link at once. The type and the status don't change here: the status moves through the publish, pause, resume, archive and unarchive actions.
 */
export const zPatchDistributionRequest = z.strictObject({
  name: z.string().min(1).max(100).optional(),
  access: zDistributionAccess.optional(),
  pin: z
    .string()
    .regex(/^[0-9]{4}$/)
    .nullish(),
  isVerifyEmailEnabled: z.boolean().optional(),
  recaptcha: zDistributionRecaptcha.nullish(),
  finishLater: zFinishLater.nullish(),
  shareCard: zDistributionShareCard.optional(),
  slug: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9-]+$/)
    .nullish(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

export type PatchDistributionRequestZodType = z.infer<typeof zPatchDistributionRequest>;

/**
 * Stored with the invite and changed together with the timestamp that changes it, except `expired`, which is read from `expiresAt`: a `created`, `opened` or `started` invite whose expiry has passed is `expired`. When several apply, the first of `completed`, `revoked`, `expired`, `started`, `opened` and `created` is the status. `completed` and `revoked` are final. `expired` is not: moving the expiry later makes the invite answerable again. `expired` depends on the current time, so an invite can change status between two reads without anyone touching it.
 *
 */
export const zSurveyInviteStatus = z.enum([
  "created",
  "opened",
  "started",
  "completed",
  "expired",
  "revoked",
]);

export type SurveyInviteStatusZodType = z.infer<typeof zSurveyInviteStatus>;

/**
 * The invite's Embedded Data, **keyed by field name**, with text, number or boolean values. The values go onto the invite's response and are private: the respondent sees one only where the survey itself shows it (logic, recall, a pre-selected answer).
 *
 * On a write, a name must be an Embedded Data field the survey declares; a locked field, a reserved name and a field the survey's logic computes are refused by name with **422**, as is a value that is not a text, number or boolean. The whole map is at most **16 KB** as JSON (**422** over it). On a read, a value whose field was later removed from the survey, or locked, is returned as stored.
 *
 */
export const zSurveyInviteEmbeddedData = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

export type SurveyInviteEmbeddedDataZodType = z.infer<typeof zSurveyInviteEmbeddedData>;

/**
 * The fields every survey invite shape carries. Open on purpose and never a shape by itself: each shape composes it with `allOf` and closes the result with `unevaluatedProperties: false`.
 */
export const zSurveyInviteBase = z.object({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
  status: zSurveyInviteStatus,
  link: z.string().nullable(),
  externalReference: z.string().nullable(),
  embeddedData: zSurveyInviteEmbeddedData,
  contactId: z.cuid2().nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  openedAt: z.iso.datetime({ offset: true }).nullable(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  completedAt: z.iso.datetime({ offset: true }).nullable(),
  revokedAt: z.iso.datetime({ offset: true }).nullable(),
  source: z.enum(["api", "workflow"]),
  workflowId: z.cuid2().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type SurveyInviteBaseZodType = z.infer<typeof zSurveyInviteBase>;

/**
 * A survey invite: one entry to a link survey that is answered once, made for one recipient and one occasion. Making it sends nothing; the caller delivers `link` itself. Never carries the token's hash or the workspace. There is no `responseId`.
 */
export const zSurveyInvite = z.strictObject({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
  status: zSurveyInviteStatus,
  link: z.string().nullable(),
  externalReference: z.string().nullable(),
  embeddedData: zSurveyInviteEmbeddedData,
  contactId: z.cuid2().nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  openedAt: z.iso.datetime({ offset: true }).nullable(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  completedAt: z.iso.datetime({ offset: true }).nullable(),
  revokedAt: z.iso.datetime({ offset: true }).nullable(),
  source: z.enum(["api", "workflow"]),
  workflowId: z.cuid2().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type SurveyInviteZodType = z.infer<typeof zSurveyInvite>;

/**
 * The contact the invite's response is tied to, named by exactly one of its ID, email or user ID. Email and user ID are looked up in the workspace's contact directory. Needs the contacts licence: a call in which any row names a contact answers **403** without it.
 */
export const zSurveyInviteContact = z.union([
  z.strictObject({
    id: z.cuid2(),
  }),
  z.strictObject({
    email: z.string().min(1),
  }),
  z.strictObject({
    userId: z.string().min(1),
  }),
]);

export type SurveyInviteContactZodType = z.infer<typeof zSurveyInviteContact>;

/**
 * One invite to make. Every field is optional; an empty row makes an invite with nothing attached.
 *
 */
export const zCreateSurveyInviteRow = z.strictObject({
  externalReference: z.string().optional(),
  embeddedData: zSurveyInviteEmbeddedData.optional(),
  contact: zSurveyInviteContact.optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});

export type CreateSurveyInviteRowZodType = z.infer<typeof zCreateSurveyInviteRow>;

/**
 * The rows to make, and one setting for the whole call. The call is all or nothing: every row is checked before any is written, and one bad row refuses the call with **422** naming each bad row by its position (at most 50 are named), and makes no invite.
 *
 * **Limits.** At most **1,000** rows (**422** over it; 100 over MCP). The body is at most **8 MB** (**413** over it), and that limit binds first: 1,000 rows with 16 KB of Embedded Data each are about 16 MB, so send rows that large in smaller batches.
 *
 */
export const zCreateSurveyInvitesRequest = z.strictObject({
  distributionId: z.cuid2(),
  invites: z.array(zCreateSurveyInviteRow).min(1),
  onContactNotFound: z.enum(["reject", "createWithoutContact"]).optional().default("reject"),
});

export type CreateSurveyInvitesRequestZodType = z.infer<typeof zCreateSurveyInvitesRequest>;

/**
 * One row of the create answer, in the order of the rows sent.
 */
export const zCreatedSurveyInvite = z.strictObject({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
  status: zSurveyInviteStatus,
  link: z.string().nullable(),
  externalReference: z.string().nullable(),
  embeddedData: zSurveyInviteEmbeddedData,
  contactId: z.cuid2().nullable(),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
  openedAt: z.iso.datetime({ offset: true }).nullable(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  completedAt: z.iso.datetime({ offset: true }).nullable(),
  revokedAt: z.iso.datetime({ offset: true }).nullable(),
  source: z.enum(["api", "workflow"]),
  workflowId: z.cuid2().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  created: z.boolean(),
});

export type CreatedSurveyInviteZodType = z.infer<typeof zCreatedSurveyInvite>;

/**
 * What to change. Both fields in one call are all or nothing; a field left out stays as it is.
 *
 * **What can change when.** `embeddedData` can change while the invite was never opened and is not revoked, also when it has expired. `expiresAt` can change until the invite is completed or revoked. Anything else answers **409** `invalid_invite_state`, naming the invite's status and the field.
 *
 */
export const zPatchSurveyInviteRequest = z.strictObject({
  embeddedData: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]).nullable()).optional(),
  expiresAt: z.iso.datetime({ offset: true }).nullish(),
});

export type PatchSurveyInviteRequestZodType = z.infer<typeof zPatchSurveyInviteRequest>;

/**
 * A survey's preview link: its one link for reviewing it without a Formbricks account. It opens a link survey or a web/app survey in any status and saves nothing. The token is only ever part of `link`.
 */
export const zSurveyPreviewLink = z.strictObject({
  surveyId: z.cuid2(),
  enabled: z.boolean(),
  link: z.url().nullable(),
});

export type SurveyPreviewLinkZodType = z.infer<typeof zSurveyPreviewLink>;

/**
 * Whether the survey's preview link is on.
 */
export const zUpdateSurveyPreviewLinkRequest = z.strictObject({
  enabled: z.boolean(),
});

export type UpdateSurveyPreviewLinkRequestZodType = z.infer<typeof zUpdateSurveyPreviewLinkRequest>;

/**
 * What the respondent was **not shown**: the parts of the survey a show-if, a hidden option or a question left with no options kept from them, by stable ids. The survey records it while the respondent answers, so it says what was decided at answer time; editing a show-if later never changes it. Anything not listed was shown, or never reached.
 *
 * An answer to an item that ended up hidden (after the respondent went back or changed an earlier answer) is removed from the response, so a listed element has no answer in `answers[]`. Read the base of a question as "everyone who reached it, minus those it lists".
 *
 */
export const zResponseNotShown = z.strictObject({
  blocks: z.array(z.string()).optional(),
  elements: z.array(z.string()).optional(),
  options: z.record(z.string(), z.array(z.string())).optional(),
  rows: z.record(z.string(), z.array(z.string())).optional(),
  columns: z.record(z.string(), z.array(z.string())).optional(),
});

export type ResponseNotShownZodType = z.infer<typeof zResponseNotShown>;

/**
 * Receipt describing how `answers[]` and `embeddedData[]` labels were produced. It exists so a consumer can tell whether the labels it is reading are the wording the respondent actually saw.
 *
 */
export const zResponseResolution = z.strictObject({
  labelPolicy: z.enum(["currentSurveyDefinition"]),
  labelsLanguage: z.string().nullable(),
  surveyUpdatedAt: z.iso.datetime({ offset: true }),
});

export type ResponseResolutionZodType = z.infer<typeof zResponseResolution>;

/**
 * Fields every answer carries, whatever the element type. `elementType` selects the value-bearing shape — see `ResponseAnswer`.
 */
export const zResponseAnswerBase = z.object({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum([
    "openText",
    "multipleChoiceSingle",
    "multipleChoiceMulti",
    "nps",
    "rating",
    "csat",
    "ces",
    "consent",
    "pictureSelection",
    "cta",
    "date",
    "fileUpload",
    "cal",
    "matrix",
    "address",
    "ranking",
    "contactInfo",
    "signature",
    "formFields",
  ]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
});

export type ResponseAnswerBaseZodType = z.infer<typeof zResponseAnswerBase>;

/**
 * Free-text answer to an `openText` element.
 */
export const zResponseAnswerText = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["openText"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  valueText: z.string(),
  inputType: z.enum(["text", "email", "url", "number", "phone"]).optional(),
});

export type ResponseAnswerTextZodType = z.infer<typeof zResponseAnswerText>;

/**
 * Numeric-scale answer. Covers `nps` (0–10), `rating` (configurable range and presentation), `csat` and `ces`.
 */
export const zResponseAnswerNumber = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["nps", "rating", "csat", "ces"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  valueNumber: z.number(),
  range: z.strictObject({
    min: z.number(),
    max: z.number(),
  }),
  scale: z.enum(["number", "smiley", "star"]).optional(),
});

export type ResponseAnswerNumberZodType = z.infer<typeof zResponseAnswerNumber>;

/**
 * Acknowledgement answer. Covers `consent` (accepted) and `cta` (clicked through). A `cta` element the respondent skipped has no entry in `answers[]` at all.
 */
export const zResponseAnswerBoolean = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["consent", "cta"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  valueBoolean: z.boolean(),
  rawValue: z.string(),
});

export type ResponseAnswerBooleanZodType = z.infer<typeof zResponseAnswerBoolean>;

/**
 * How a stored raw value was resolved against the current survey definition. Precedence is fixed and applied in this order:
 *
 * - `exact` — the stored value matched an option **id** in the current definition.
 * - `label` — the stored value matched an option's **label text** (ids are stable, labels are
 * editable and language-dependent, so a label match is weaker evidence).
 *
 * - `other` — the value arrived through the element's **Other** free-text input. Only reported when
 * the element actually has that input enabled and the value was submitted through it.
 *
 * - `unmatched` — no option resolves. The raw value is still returned; it is **not** silently
 * reclassified as `other`, because a *renamed* option is also unmatched text and filing it as a
 * write-in would misattribute the answer.
 *
 */
export const zResponseValueMatch = z.enum(["exact", "label", "other", "unmatched"]);

export type ResponseValueMatchZodType = z.infer<typeof zResponseValueMatch>;

/**
 * One selected option within a choice-style answer. `optionId` plus `rawValue` is deliberately a two-field split — the same split the Hub stores as `value_id` plus `value_text` — because option ids are stable while labels are editable and language-dependent. Consumers that need to group or compare across time should key on `optionId`; consumers rendering to a human should use `optionLabel`.
 *
 */
export const zResponseSelection = z.strictObject({
  optionId: z.string().nullable(),
  optionLabel: z.string().nullable(),
  rawValue: z.string(),
  match: zResponseValueMatch,
  rank: z.int().gte(1).optional(),
});

export type ResponseSelectionZodType = z.infer<typeof zResponseSelection>;

/**
 * Choice-style answer. Covers `multipleChoiceSingle`, `multipleChoiceMulti`, `pictureSelection` and `ranking`. See `ResponseValueMatch` for how each selection was resolved and why an unresolvable value is never reclassified as a write-in.
 */
export const zResponseAnswerSelection = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["multipleChoiceSingle", "multipleChoiceMulti", "pictureSelection", "ranking"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  selections: z.array(zResponseSelection),
});

export type ResponseAnswerSelectionZodType = z.infer<typeof zResponseAnswerSelection>;

/**
 * Date answer.
 */
export const zResponseAnswerDate = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["date"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  valueDate: z.string(),
});

export type ResponseAnswerDateZodType = z.infer<typeof zResponseAnswerDate>;

/**
 * File-upload answer.
 */
export const zResponseAnswerFileUpload = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["fileUpload"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  fileUrls: z.array(z.string()),
  fileCount: z.int().gte(0).optional(),
});

export type ResponseAnswerFileUploadZodType = z.infer<typeof zResponseAnswerFileUpload>;

/**
 * Signature answer. A `signature` element the respondent skipped is still returned, with an empty `imageUrl`, like an unchecked consent or an unfilled Other: `answers[]` carries every stored value, so a client can write it straight back.
 */
export const zResponseAnswerSignature = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["signature"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  imageUrl: z.string(),
});

export type ResponseAnswerSignatureZodType = z.infer<typeof zResponseAnswerSignature>;

/**
 * Scheduling answer for a `cal` element. The answer itself is the fact of the booking; the details Cal.com reported at that moment are in `booking`. The meeting lives in the scheduling provider, so a later change there is not reflected.
 */
export const zResponseAnswerBooking = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["cal"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  booked: z.boolean(),
  rawValue: z.string(),
  booking: z
    .strictObject({
      status: z.enum(["booked"]),
      uid: z.string().optional(),
      title: z.string().optional(),
      startTime: z.string().optional(),
      endTime: z.string().optional(),
      eventTypeId: z.string().optional(),
      bookingStatus: z.string().optional(),
      paymentRequired: z.string().optional(),
      isRecurring: z.string().optional(),
      videoCallUrl: z.string().optional(),
    })
    .optional(),
});

export type ResponseAnswerBookingZodType = z.infer<typeof zResponseAnswerBooking>;

/**
 * Matrix answer — one selected column per answered row.
 */
export const zResponseAnswerMatrix = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["matrix"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  rows: z.array(
    z.strictObject({
      rawKey: z.string(),
      rowId: z.string().nullish(),
      rowLabel: z.string(),
      columnId: z.string().nullish(),
      columnLabel: z.string().nullable(),
      rawValue: z.string(),
      match: zResponseValueMatch,
    })
  ),
});

export type ResponseAnswerMatrixZodType = z.infer<typeof zResponseAnswerMatrix>;

/**
 * Composite answer whose value is a set of labelled sub-fields. Covers `address` and `contactInfo`. Stored as a positional array of strings, which is why every slot is reported.
 */
export const zResponseAnswerComposite = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["address", "contactInfo"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  fields: z.array(
    z.strictObject({
      slot: z.int().gte(0),
      fieldId: z.enum([
        "addressLine1",
        "addressLine2",
        "city",
        "state",
        "zip",
        "country",
        "firstName",
        "lastName",
        "email",
        "phone",
        "company",
      ]),
      fieldLabel: z.string(),
      valueText: z.string(),
    })
  ),
});

export type ResponseAnswerCompositeZodType = z.infer<typeof zResponseAnswerComposite>;

/**
 * Answer to a `formFields` element. Stored as an object keyed by form field id, so reordering or relabelling a field never moves an answer. `match` is `exact` or `unmatched`.
 */
export const zResponseAnswerFormFields = z.strictObject({
  position: z.int().gte(1),
  elementId: z.string(),
  elementType: z.enum(["formFields"]),
  elementLabel: z.string(),
  durationSeconds: z.number().gte(0).lte(86400).optional(),
  fields: z.array(
    z.strictObject({
      fieldId: z.string(),
      fieldCode: z.string().nullable(),
      fieldLabel: z.string(),
      valueText: z.string(),
      match: zResponseValueMatch,
    })
  ),
});

export type ResponseAnswerFormFieldsZodType = z.infer<typeof zResponseAnswerFormFields>;

/**
 * One answer, carrying the element's id, its label, its type and its value. `elementType` selects the shape: switch on it rather than probing for which value field is present.
 *
 * Answers are a **typed array**, not a map keyed by element id, because a consumer holding only a response would otherwise see bare ids and have to fetch the survey and join to learn what was asked — a join that is easy to get wrong and that agent clients cannot make cheaply. The array also separates answers from hidden fields and variables, which the stored representation mixes into one flat map. Non-answer data lives in `embeddedData[]`.
 *
 * Several element types share a value shape and therefore a schema — the four numeric scales, the four choice styles, the two composites. All nineteen element types are covered.
 *
 * Only elements the respondent actually reached appear here. Data whose element has since been deleted appears in `unresolved[]` instead.
 *
 */
export const zResponseAnswer = z.union([
  zResponseAnswerText,
  zResponseAnswerNumber,
  zResponseAnswerBoolean,
  zResponseAnswerSelection,
  zResponseAnswerDate,
  zResponseAnswerFileUpload,
  zResponseAnswerSignature,
  zResponseAnswerBooking,
  zResponseAnswerMatrix,
  zResponseAnswerComposite,
  zResponseAnswerFormFields,
]);

export type ResponseAnswerZodType = z.infer<typeof zResponseAnswer>;

/**
 * One piece of non-answer data carried by the response. Survey **variables**, **hidden fields** and **auto-captured context** are one concept here rather than three parallel ones: they all have a key, a provenance, a declared type and a label, and consumers treat them alike.
 *
 * Auto-captured (`reserved`) entries are drawn from the Embedded Data field catalog, which declares a privacy policy per field (`keep` / `drop` / `redactQuery`). Two of those act **before** this API sees the response, and one is a rule this API adds:
 *
 * - `drop` is an **ingest-time** policy, not a filter applied here: when the survey has "Anonymize
 * responses" enabled the field is never captured, so it is absent from the response for every
 * consumer. With anonymization off it is captured and appears here normally.
 *
 * - `redactQuery` is applied on **every** read, anonymization or not — `url`, `pageReferrer` and
 * `visitEntryReferrer` carry their query string stripped.
 *
 * - `ipAddress` is **never** projected by this API, in any view. That is a v3 rule rather than a
 * catalog behaviour: the catalog reads the field, and the dashboard shows it. Do not infer the same
 * suppression for the other `drop` fields.
 *
 *
 * Where a survey's own field and a catalog entry share a name, both appear — the declared one as `ingested` or `computed`, the auto-captured one as `reserved` — and `kind` is what tells them apart. Neither shadows the other, because each is a real value the response carries and dropping one would hide data the author can see elsewhere.
 *
 * Which catalog entries appear at all is a third axis, `display`, and this collection carries the ones that are not `none`. The `none` set is the response's own identity and timing — `responseId`, `surveyId`, `finished`, `language`, `durationSeconds`, `startedAt`, `finishedAt` — every one of which is already a first-class field on the response. Without that filter they would each appear twice in the same payload, once at the top level and once here.
 *
 */
export const zResponseEmbeddedDatum = z.strictObject({
  key: z.string(),
  kind: z.enum(["ingested", "computed", "reserved"]),
  type: z.enum(["string", "number", "boolean", "date"]),
  label: z.string(),
  value: z.union([z.string(), z.number(), z.boolean()]),
});

export type ResponseEmbeddedDatumZodType = z.infer<typeof zResponseEmbeddedDatum>;

/**
 * One stored answer or field value, in the four shapes the v3 contract can carry: a string, a number, a list of strings, or a string-to-string map.
 *
 * Declared once and referenced by `ResponseDataMap` and `ResponseUnresolvedEntry.rawValue`, so the two places that publish stored JSON cannot drift apart. A stored value outside these shapes (a legacy JSON `null`, an array with non-string items, a map with non-string values) is not published at all rather than reaching a client as a body this contract would reject.
 *
 */
export const zResponseRawValue = z.union([
  z.string(),
  z.number(),
  z.array(z.string()),
  z.record(z.string(), z.string()),
]);

export type ResponseRawValueZodType = z.infer<typeof zResponseRawValue>;

/**
 * Stored data that nothing in the current survey definition can account for. Deleting an element, a hidden field or a variable leaves its values behind on already-collected responses and nothing cleans them up, so the payload reports them here instead of dropping them silently or faking them into `answers[]` without a type or a label. Consumers doing analysis can ignore this array; consumers doing export or migration should not.
 *
 * **A declared field's `defaultValue` takes precedence over anything unreadable stored under its key**, and that is worth stating because this collection otherwise reads as exhaustive. Resolution falls back to the default before a value is ever judged unreadable, so a field that declares one always resolves — and the stored bytes, whatever their shape, are reported nowhere. Only a field with **no** `defaultValue` can reach `valueShapeMismatch`.
 * A **scalar** under a defaultless field is not reported either, and the cause is the reporting guard rather than `locked`. Only `resolveEmbeddedValue` consults the lock; the guard that decides what reaches this collection admits objects only. So an uncoercible scalar — `"yes"` under a boolean field — resolves to nothing and is then excluded for being a scalar, lock or no lock. A non-scalar under a lockless, defaultless field is what does reach `valueShapeMismatch`. Neither omission is a silent drop by accident — one follows from resolution order, the other from the reporting guard — and both are written down so a consumer does not read `unresolved[]` as a guarantee that nothing was left behind. If either proves to matter in practice a reason code can be added without breaking anyone, whereas removing one could not — which is why this is documentation rather than a guess at a fifth enum member.
 *
 */
export const zResponseUnresolvedEntry = z.strictObject({
  key: z.string(),
  rawValue: zResponseRawValue,
  reason: z.enum(["elementNotInSurvey", "variableNotInSurvey", "valueShapeMismatch"]),
});

export type ResponseUnresolvedEntryZodType = z.infer<typeof zResponseUnresolvedEntry>;

/**
 * A tag applied to a response, as a lightweight reference: its id and name. Tags themselves are managed in the Formbricks app, not through this API.
 *
 */
export const zResponseTag = z.strictObject({
  id: z.cuid2(),
  name: z.string(),
});

export type ResponseTagZodType = z.infer<typeof zResponseTag>;

/**
 * Fields shared by both response views. Self-describing: `answers[]` carries each element's id, label, type and value, so a consumer can read a response without also fetching the survey.
 *
 * Deliberately open — `ResponseListItem` and `ResponseResource` compose this and close themselves, so that the detailed view can add fields without the base rejecting them.
 *
 */
export const zResponseBase = z.object({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  surveyName: z.string(),
  workspaceId: z.cuid2(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  finished: z.boolean(),
  endingId: z.string().nullable(),
  language: z.string().nullable(),
  outcome: z.enum(["lowQuality"]).nullable(),
  notShown: zResponseNotShown.nullable(),
  distributionId: z.cuid2().nullable(),
  durationSeconds: z.number().gte(0).optional(),
  resolution: zResponseResolution,
  answers: z.array(zResponseAnswer),
  embeddedData: z.array(zResponseEmbeddedDatum),
  unresolved: z.array(zResponseUnresolvedEntry),
  tags: z.array(zResponseTag),
});

export type ResponseBaseZodType = z.infer<typeof zResponseBase>;

/**
 * A survey response as returned by the list endpoint. Self-describing: `answers[]` carries each element's id, label, type and value, so a consumer can read a response without also fetching the survey.
 *
 * `answers[]` and `embeddedData[]` ship on the list view as well as the detailed view — they are the point of the resource, and withholding them from the list would force consumers into an N+1 of item reads. The list view omits only the identity and provenance fields: `contact`, `displayId` and `singleUseId`. See `ResponseResource` for those.
 *
 */
export const zResponseListItem = z.strictObject({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  surveyName: z.string(),
  workspaceId: z.cuid2(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  finished: z.boolean(),
  endingId: z.string().nullable(),
  language: z.string().nullable(),
  outcome: z.enum(["lowQuality"]).nullable(),
  notShown: zResponseNotShown.nullable(),
  distributionId: z.cuid2().nullable(),
  durationSeconds: z.number().gte(0).optional(),
  resolution: zResponseResolution,
  answers: z.array(zResponseAnswer),
  embeddedData: z.array(zResponseEmbeddedDatum),
  unresolved: z.array(zResponseUnresolvedEntry),
  tags: z.array(zResponseTag),
});

export type ResponseListItemZodType = z.infer<typeof zResponseListItem>;

/**
 * The list `meta` for responses — pagination plus a bounded, opt-in total. Both counting fields are `required` but nullable, so `includeTotalCount=false` answers `null` rather than omitting them.
 */
export const zResponseListMeta = z.strictObject({
  limit: z.int().gte(1),
  nextCursor: z.string().nullable(),
  totalCount: z.int().gte(0).nullable(),
  totalCountRelation: z.enum(["eq", "gte"]).nullable(),
});

export type ResponseListMetaZodType = z.infer<typeof zResponseListMeta>;

/**
 * Answers as stored, **keyed by element id**.
 *
 * Hidden-field values do not live here. They are stored in the same underlying map, but that is a storage detail rather than part of this contract: a hidden field is an Embedded Data field, and Embedded Data is addressed by name through `embeddedData`.
 *
 * A hidden field's name appearing as a key here is rejected rather than silently written to the wrong namespace — with **422**, not 400, because knowing that a key names a hidden field means loading the survey, and these operations route every failure that needs stored state to 422. The problem carries `invalid_params[]` with `name` set to the offending key, `code: unsupported_field` and `referenceType: hiddenField`, so a client can point at it without parsing prose.
 *
 * A key that is **also** an element id is the exception, and it is **accepted**: the answer owns that address. Answers and hidden fields do share one slot, and the older surveys that declare a field named after a question have exactly one value under that key — but it is always the answer's. The field is dropped at ingest with `element_id_collision` (`packages/types/embedded-data-ingest.ts`) and filtered again in the renderer before it can reach a submission, precisely so a display-time field value cannot land on top of what the respondent answered. So on such a survey `answers[]` carries the value, `embeddedData` neither reports it nor accepts a write for it, and refusing the key here would block the only write that fits it.
 *
 * New surveys cannot reach that state through the editor or `POST`/`PATCH /api/v3/surveys`, which refuse an element id colliding with a declared field name. Both v1 management survey writes still accept one — that guard reads variable and hidden-field names but never element ids — so this set, unlike the reserved-name one, is still growing.
 *
 * Keeping the two apart is what lets the storage layout change underneath — the legacy columns go away eventually — without this contract either following it or breaking a round-trip it promised.
 *
 * The value shapes are the stored ones, and they differ by element type. `ResponseAnswer` documents each; `answers[]` on the read is the resolved view of this same map.
 *
 * **Bounds are a write-side concern and live on `ResponseDataMapInput`, not here.** This schema is the stored shape, and a read must describe what the API can actually return: responses written through the v1 and v2 APIs are not guaranteed to fit these bounds, and can carry more keys — or a longer multi-select — than a v3 write would accept. Declaring the write bounds on this schema would make `GET /api/v3/responses/{responseId}` promise something it cannot keep for those rows.
 *
 */
export const zResponseDataMap = z.record(z.string(), zResponseRawValue);

export type ResponseDataMapZodType = z.infer<typeof zResponseDataMap>;

export const zResponseDataMapInput = zResponseDataMap;

export type ResponseDataMapInputZodType = z.infer<typeof zResponseDataMapInput>;

/**
 * Embedded Data values to write, **keyed by field name**.
 *
 * This is the write counterpart of `embeddedData[]` on the read, and it is keyed the way an author names a field rather than the way storage addresses it. A hidden field is stored under its name but a variable is stored under its cuid, and that split is an implementation detail of the storage layout — the server resolves a name to its storage key through the survey's Embedded Data links, so a caller never sees a cuid and never has to know which kind it is writing.
 *
 * **Which kinds are writable:**
 *
 * - `ingested` (hidden fields) — accepted, through the same ingest contract the SDK uses: the name
 * must be declared on the survey, the value is coerced to the field's declared `type`, a `locked`
 * field ignores the write, and the whole payload is bounded. A name the survey does not declare is
 * a **422** rather than a silent drop — knowing whether a name is declared means loading the
 * survey, and these operations route every failure that needs stored state to 422.
 *
 * - `computed` (variables) — accepted, because a management caller correcting a response needs to,
 * and v1 and v2 both allow it today.
 *
 * - `reserved` — refused. Auto-captured context describes the submission environment, and a
 * caller-supplied value would be fiction. The three exceptions are `source`, `url` and `action`,
 * which `ResponseMetaInput` accepts for exactly the replay case.
 *
 *
 * Values follow their field's declared type. A field the payload omits is left as it is; this is a merge over named fields, not a replacement of the collection.
 *
 * `null` **clears** a field. Omission and `null` therefore mean different things — leave it alone versus remove its value — which is the only reading that makes a merge-shaped map able to express deletion at all. A cleared field is then absent from `embeddedData[]` on the next read, exactly as one that was never written, and a field whose definition carries a `defaultValue` falls back to that default rather than disappearing.
 *
 * **An ambiguous name is refused.** The read says `key` is unique per `kind` rather than across the collection, because a survey predating the reserved-name guard can hold a variable and a hidden field under one name. This map has no `kind`, so on such a survey a name cannot say which field it means — and guessing would write the caller's value into the wrong one. A name that matches more than one declared field is a **422** naming it, for the same reason as an undeclared one; rename one side on the survey to clear it. The set is finite, frozen and tracked, and nothing new can enter it.
 *
 * Reserved names collide differently and are not ambiguous: `reserved` is not writable at all, so a name that matches both a declared field and a catalog entry resolves to the declared one.
 *
 * **At most 500 names.** Every name that matches no declared field becomes its own `invalid_params` entry naming it, so without a cap a large body answers with a 422 several times its own size. A generous cap: a survey written through this API declares at most 200 hidden fields and 100 variables, so 500 leaves room for both.
 *
 */
export const zResponseEmbeddedDataInput = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]).nullable()
);

export type ResponseEmbeddedDataInputZodType = z.infer<typeof zResponseEmbeddedDataInput>;

/**
 * Per-element time-to-complete, keyed by element id, in **milliseconds**. Accepted on create so that a caller replaying a real submission can carry its timing; reads report the same information as `durationSeconds` in seconds, on each answer and summed at the top level.
 *
 * This is client-reported telemetry, not a measurement the server can vouch for, so each value is clamped into `[0, 86400000]` (24 hours per element) rather than rejected — a noisy timing value should never cost you the response. Any finite *value* is therefore accepted, and none is declared out of range.
 *
 * The number of **entries** is capped at 2,000, matching `data`: a response holds one timing per element, so anything beyond that is not telemetry the server can use. A map with more entries is **rejected** — `maxProperties` below is enforced during request validation, so the whole write fails rather than the excess being trimmed or stored.
 *
 * **Do not send a `_total` key.** The server owns that bucket: it drops any `_total` you supply and writes its own when the response is finished, by summing the element entries. Sending one therefore changes nothing rather than skewing the stored total, and `durationSeconds` on the read is computed from the element entries regardless.
 *
 * **An omitted map is not the same as an empty one.** Omitting `ttc` stores no timings at all and the response reports no `durationSeconds`; sending `{}` on a finished response stores a `_total` of zero, which reads as "completed instantly".
 *
 */
export const zResponseTtcMap = z.record(z.string(), z.number());

export type ResponseTtcMapZodType = z.infer<typeof zResponseTtcMap>;

/**
 * Submission context, on the narrow subset a caller can legitimately supply. A management-API create has no browser behind it, so unlike a client-side submission there is nothing for the server to auto-capture — if these are not sent they are simply absent, which is why the API accepts them at all rather than treating all context as server-derived.
 *
 * Deliberately **not** accepted here, because the routes derive them from the request itself and a caller-supplied value would be fiction: `country`, `latitude`, `longitude`, `userAgent` (the browser/OS/device breakdown is nested under it, there is no top-level `device` key) and `ipAddress`. `ipAddress` is additionally never projected by v3 on read, in any view. Nor are `openedByCreativeId` and `openedByCreativeName`: only the client ingest routes stamp them, after checking the creative opened that survey.
 *
 * The stored `meta` is wider than this input. It also carries a block of browser-runtime context — `pagePath`, `pageReferrer`, the five `utm*` keys, the four screen/viewport dimensions, `timezone` and `locale` — which the SDK captures and which this endpoint does **not** currently accept, so sending one is a 400. That is a gap rather than a decision: an integration replaying a real submission can legitimately carry `utmSource` or `pagePath`, and those are live catalog entries that read back in `embeddedData[]`. Whether v3 create accepts them is open on the write ticket.
 *
 * Reads surface what is stored as `reserved` entries in `embeddedData[]`.
 *
 */
export const zResponseMetaInput = z.strictObject({
  source: z.string().max(512).optional(),
  url: z.string().max(2048).optional(),
  action: z.string().max(512).optional(),
});

export type ResponseMetaInputZodType = z.infer<typeof zResponseMetaInput>;

/**
 * Creates a survey response. **This is a real submission**: it runs the full response pipeline — webhooks, integrations, follow-ups, quota evaluation, and Hub ingestion once the response is finished — and it counts against metered monthly responses, exactly as a v1/v2 management create does today. It is not an import primitive; a dedicated import path is future work.
 *
 * The workspace is resolved from `surveyId`, so unlike `POST /api/v3/surveys` there is no `workspaceId` in the body — the caller cannot choose which scope it is authorized against.
 *
 * Unsupported fields are rejected rather than ignored. Absent by design, each for its own reason:
 *
 * - `createdAt` and `updatedAt` are **server-owned** — see `ResponseListItem.createdAt`. This is the
 * one capability v3 does not carry over from v2, and it is why bulk historical loading still
 * belongs on v2 until a dedicated import path exists.
 *
 * - `userId` is not accepted: a contact `userId` is a non-unique **attribute**, not a column, so it
 * cannot safely identify who to attribute a response to. Link the contact explicitly with
 * `contactId`.
 *
 * - `contactAttributes` is not accepted, and never was writable — v1/v2 snapshot it from the linked
 * contact. v3 does not expose the snapshot at all; `contact` covers the need.
 *
 * - `meta.ipAddress`, and the derived `userAgent` / `country` / `device` family, are not accepted;
 * see `ResponseMetaInput` for what is.
 *
 */
export const zCreateResponseRequest = z.strictObject({
  surveyId: z.cuid2(),
  finished: z.boolean(),
  data: zResponseDataMap,
  embeddedData: zResponseEmbeddedDataInput.optional(),
  ttc: zResponseTtcMap.optional(),
  meta: zResponseMetaInput.optional(),
  tags: z.array(z.cuid2()).max(100).optional(),
  endingId: z.string().nullish(),
  language: z.string().nullish(),
  contactId: z.cuid2().optional(),
  displayId: z.cuid2().optional(),
  singleUseId: z.string().min(1).max(255).optional(),
});

export type CreateResponseRequestZodType = z.infer<typeof zCreateResponseRequest>;

/**
 * The contact that submitted the response, when the response is identified. Present on the detailed view only — the list view omits it. `null` for anonymous (link-survey) responses.
 *
 */
export const zResponseContact = z.strictObject({
  id: z.cuid2(),
  userId: z.string().nullish(),
});

export type ResponseContactZodType = z.infer<typeof zResponseContact>;

/**
 * A survey response in the detailed view, as returned by `GET /api/v3/responses/{responseId}` and by the write endpoints. Everything in `ResponseListItem`, plus the identity and provenance fields the list view omits.
 *
 * It also carries `data` — the answers as stored, returned unchanged, so a client can read a response, edit an answer and send it straight back. A stored value outside the `ResponseRawValue` shapes (a legacy format or a JSON `null`) is withheld from `data`, and `PATCH` keeps it when the key is left out. Embedded Data is not echoed in stored form: the read's `embeddedData[]` and a request's `embeddedData` map already address the same fields by the same names, so a second raw map would only republish the storage layout. That is the property v1/v2 had for free by being symmetric, and the one OpenAPI 3.1.1 argues for directly: its "Validating `readOnly` and `writeOnly`" section notes that making clients strip fields before a write is "burdensome for clients, particularly when the JSON data is complex or deeply nested".
 *
 * They are not the *same* view, and the differences are deliberate. A write accepts `ingested` and `computed` fields only: a `reserved` entry describes the submission environment, and being able to read one back is not a licence to author it. An unset field is **omitted** from the read while `null` on a write **clears** one, because a merge-shaped map has no other way to spell deletion. And a name the read returns twice under different `kind`s cannot be written at all — see `ResponseEmbeddedDataInput`, which refuses an ambiguous name rather than guessing.
 *
 * Values themselves round-trip: within those two kinds every value the read emits is accepted verbatim on a write, and a `date` reads and writes as the same ISO-8601 string. So a read-edit-write cycle loses nothing except in two cases, both confined to rows v1 or v2 wrote. The first is the finite set of legacy surveys carrying one name as both a variable and a hidden field, where the write refuses the name outright. The second is a `data` map holding more keys than `ResponseDataMapInput` accepts: the stored map is unbounded and the write bound is not, so such a response cannot be patched here — and trimming it to fit is not a workaround, since `data` is replaced wholesale and an omitted key is a deletion.
 *
 * Note which fields carry `readOnly` here and which do not, because it is the opposite of what an "echo" framing would suggest. `readOnly` means a value is managed exclusively by the server, so it marks the **derived** views — `answers[]`, `embeddedData[]`, `unresolved[]`, `resolution`, the denormalized `surveyName` and `workspaceId`, the timestamps, `durationSeconds` and `id`. `data` is *not* read-only: it is exactly what the write endpoints accept, and leaving it unmarked is what makes this representation round-trippable rather than merely informative.
 *
 * To correct one answer, read this resource, take `data`, change the entry you want and `PATCH` `{ "data": … }`. Send only the fields you are changing — `PATCH` rejects unknown and non-patchable keys, so passing the whole representation back verbatim is not the intended flow; passing `data` back is.
 *
 * **Never exposed on this resource, in either view:** the respondent's IP address, and the `contactAttributes` snapshot that v1/v2 return. That snapshot is copied from the contact at submission time and never updated after, so it is stale PII by construction — `contact` covers the legitimate need to know who answered.
 *
 */
export const zResponseResource = z.strictObject({
  id: z.cuid2(),
  surveyId: z.cuid2(),
  surveyName: z.string(),
  workspaceId: z.cuid2(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  finished: z.boolean(),
  endingId: z.string().nullable(),
  language: z.string().nullable(),
  outcome: z.enum(["lowQuality"]).nullable(),
  notShown: zResponseNotShown.nullable(),
  distributionId: z.cuid2().nullable(),
  durationSeconds: z.number().gte(0).optional(),
  resolution: zResponseResolution,
  answers: z.array(zResponseAnswer),
  embeddedData: z.array(zResponseEmbeddedDatum),
  unresolved: z.array(zResponseUnresolvedEntry),
  tags: z.array(zResponseTag),
  data: zResponseDataMap,
  contact: zResponseContact.nullable(),
  displayId: z.string().nullable(),
  singleUseId: z.string().nullable(),
  inviteId: z.cuid2().nullable(),
});

export type ResponseResourceZodType = z.infer<typeof zResponseResource>;

export const zValidateResponseCreateRequest = z.strictObject({
  operation: z.enum(["create"]),
  data: z.unknown(),
});

export type ValidateResponseCreateRequestZodType = z.infer<typeof zValidateResponseCreateRequest>;

export const zValidateResponsePatchRequest = z.strictObject({
  operation: z.enum(["patch"]),
  responseId: z.cuid2(),
  data: z.unknown(),
});

export type ValidateResponsePatchRequestZodType = z.infer<typeof zValidateResponsePatchRequest>;

export const zValidateResponseRequest = z.discriminatedUnion("operation", [
  zValidateResponseCreateRequest.extend({ operation: z.literal("create") }),
  zValidateResponsePatchRequest.extend({ operation: z.literal("patch") }),
]);

export type ValidateResponseRequestZodType = z.infer<typeof zValidateResponseRequest>;

/**
 * What a successful write **would** do, reported without doing it. This mirrors the detail that makes `POST /api/v3/surveys/validate` useful: it reports effects, not just a verdict, so a caller can see the consequences of a payload before committing thousands of them.
 *
 * Present only when `valid` is `true`.
 *
 */
export const zResponseValidationEffects = z.strictObject({
  language: z.string().nullable(),
  contactId: z.string().nullish(),
  displayId: z.string().nullish(),
  firesPipeline: z.boolean(),
  countsTowardMeteredResponses: z.boolean(),
  quotas: z
    .array(
      z.strictObject({
        quotaId: z.cuid2(),
        quotaName: z.string(),
        wouldCount: z.boolean(),
        wouldFill: z.boolean().optional(),
      })
    )
    .optional(),
  tagsToApply: z.array(z.cuid2()).optional(),
});

export type ResponseValidationEffectsZodType = z.infer<typeof zResponseValidationEffects>;

/**
 * Outcome of a dry-run validation. Deliberately the same shape as `SurveyValidationResult` — the value of this endpoint is that the two behave alike, so a client can treat validation uniformly.
 *
 * Answers are checked against the survey's own validation rules (`SurveyValidationRule`) rather than a parallel rule set, so a payload this endpoint accepts is a payload the real write accepts.
 *
 */
export const zResponseValidationResult = z.strictObject({
  valid: z.boolean(),
  operation: z.enum(["create", "patch"]),
  invalid_params: z.array(zInvalidParam),
  effects: zResponseValidationEffects.optional(),
});

export type ResponseValidationResultZodType = z.infer<typeof zResponseValidationResult>;

/**
 * Ids to delete. A POST custom method rather than a `DELETE` on the collection: a collection-level `DELETE` that loses its filters degrades into erasing every response in scope, and a distinct path cannot be reached by accident — which is exactly the shape `feedbackRecords` ships today, a collection `DELETE` whose filters are the only thing standing between a caller and the whole dataset. AIP-165 blesses the custom-method form.
 *
 */
export const zBatchDeleteResponsesRequest = z.strictObject({
  ids: z.array(z.cuid2()).min(1).max(100),
});

export type BatchDeleteResponsesRequestZodType = z.infer<typeof zBatchDeleteResponsesRequest>;

/**
 * Responses to mark Low quality, or to restore. A POST custom method modelled on `batch-delete`, so one request is one transaction over at most 100 ids. `outcome` is required: leaving it out must not read as a restore.
 *
 */
export const zBatchSetResponsesOutcomeRequest = z.strictObject({
  ids: z.array(z.cuid2()).min(1).max(100),
  outcome: z.enum(["lowQuality"]).nullable(),
});

export type BatchSetResponsesOutcomeRequestZodType = z.infer<typeof zBatchSetResponsesOutcomeRequest>;

/**
 * Partially updates a response. Strict at the top level: unknown keys return **400** rather than being ignored, and at least one patchable field must be present.
 *
 * `data` is **replaced wholesale**, not deep-merged — send the complete answer map you want stored. Keys the read withholds are kept rather than removed: hidden-field and system keys, and an answer whose stored value is outside the shapes `ResponseRawValue` publishes (a legacy format or a JSON `null`). Sending a new value for such an answer replaces it; leaving it out keeps it. `embeddedData` is the exception and merges by name: it addresses individual fields, so a field the payload omits keeps its value rather than being cleared.
 *
 * v3 replaces on purpose, where v1 and v2 merge: a merge makes it impossible to delete an answer, which a correction flow needs.
 *
 * **Every patch runs the response pipeline**, emitting `responseUpdated` — so webhooks, integrations and follow-ups fire for a correction as much as for a substantive edit. A patch that *transitions* the response to finished additionally emits `responseFinished`; one that patches an already-finished response does not re-emit it.
 *
 * Not patchable, and rejected if sent: `createdAt`, `updatedAt`, `surveyId`, `contactId`, `displayId`, `singleUseId`, `contactAttributes`, and the create-only `ttc` and `meta` — timing and submission context describe the original submission event, so they are set once and not revised. `contactId` is create-only deliberately — re-attributing an existing response to a different person is a capability only v2 offers, and it is not carried forward.
 *
 */
export const zPatchResponseRequest = z.strictObject({
  finished: z.boolean().optional(),
  endingId: z.string().nullish(),
  language: z.string().nullish(),
  outcome: z.enum(["lowQuality"]).nullish(),
  data: zResponseDataMap.optional(),
  embeddedData: zResponseEmbeddedDataInput.optional(),
  tags: z.array(z.cuid2()).max(100).optional(),
});

export type PatchResponseRequestZodType = z.infer<typeof zPatchResponseRequest>;

/**
 * What the creative is doing now, derived in this order: `archived` when archived; `draft` and `closed` (status `completed`) when the author said so; `closed` when the schedule's `endAt` has passed; `paused` when the author paused it; `scheduled` before the schedule's `startAt`; `paused` when its Destination survey isn't active (not `inProgress`, or archived); otherwise `active`.
 *
 */
export const zCreativeDisplayStatus = z.enum([
  "draft",
  "scheduled",
  "active",
  "paused",
  "closed",
  "archived",
]);

export type CreativeDisplayStatusZodType = z.infer<typeof zCreativeDisplayStatus>;

/**
 * The author's intent, and the only status a write sets: `draft` (never published), `inProgress` (published), `paused` (paused by its author) or `completed` (closed by its author). The same values as a survey's `status`.
 *
 * What visitors get is `displayStatus`, which the server derives from this value, `archivedAt`, the schedule and the Destination survey. Nothing writes `status` on its own: a schedule ending or a survey pausing changes `displayStatus` only.
 *
 */
export const zCreativeStatus = z.enum(["draft", "inProgress", "paused", "completed"]);

export type CreativeStatusZodType = z.infer<typeof zCreativeStatus>;

/**
 * Why `displayStatus` differs from what `status` alone would give: `surveyNotActive` on a `paused` creative whose Destination survey isn't active ("Paused with its survey": it comes back by itself when the survey is active again; for a Pop-up, the survey it holds or its button opens), `popupNotActive` on a `paused` creative whose Destination Pop-up isn't `active` ("Paused with its Pop-up": it comes back by itself when the Pop-up is active again), `scheduleEnded` on a `closed` creative whose `endAt` has passed, `destinationMissing` on a `paused` creative that needs a Destination (a feedback button, a banner with a button, or a Pop-up with a button) and has none, or a Pop-up whose survey item has no survey, and `actionMissing` on a `paused` creative that shows on an action and has none. Sites never show a creative paused for either of the last two until it gets what it lacks (see `warnings`). `null` otherwise. New values may be added.
 *
 */
export const zCreativeDisplayStatusReason = z
  .enum(["surveyNotActive", "popupNotActive", "scheduleEnded", "destinationMissing", "actionMissing"])
  .nullable();

export type CreativeDisplayStatusReasonZodType = z.infer<typeof zCreativeDisplayStatusReason>;

/**
 * A language the creative's texts are written in.
 */
export const zCreativeLanguage = z.strictObject({
  code: zLocaleCode,
  default: z.boolean(),
  enabled: z.boolean(),
});

export type CreativeLanguageZodType = z.infer<typeof zCreativeLanguage>;

/**
 * The survey the creative opens.
 */
export const zCreativeSurveyDestination = z.strictObject({
  type: z.enum(["survey"]),
  surveyId: z.cuid2(),
  surveyName: z.string(),
  opensAs: z.enum(["popup", "newTab"]),
});

export type CreativeSurveyDestinationZodType = z.infer<typeof zCreativeSurveyDestination>;

/**
 * The link the creative opens.
 */
export const zCreativeLinkDestination = z.strictObject({
  type: z.enum(["link"]),
  url: z.string(),
  opensAs: z.enum(["newTab"]),
});

export type CreativeLinkDestinationZodType = z.infer<typeof zCreativeLinkDestination>;

/**
 * The Pop-up the creative opens.
 */
export const zCreativePopupDestination = z.strictObject({
  type: z.enum(["popup"]),
  popupId: z.cuid2(),
  popupName: z.string(),
  popupDisplayStatus: zCreativeDisplayStatus,
});

export type CreativePopupDestinationZodType = z.infer<typeof zCreativePopupDestination>;

/**
 * What the creative opens when pressed, with the read-only `opensAs`, `surveyName`, `popupName` and `popupDisplayStatus`. A write takes `CreativeDestinationInput`, which carries none of them.
 */
export const zCreativeDestination = z.discriminatedUnion("type", [
  zCreativeSurveyDestination.extend({ type: z.literal("survey") }),
  zCreativeLinkDestination.extend({ type: z.literal("link") }),
  zCreativePopupDestination.extend({ type: z.literal("popup") }),
]);

export type CreativeDestinationZodType = z.infer<typeof zCreativeDestination>;

/**
 * An action that shows the creative when it fires. Discover action-class ids with `GET /api/v3/action-classes`.
 */
export const zCreativeTrigger = z.strictObject({
  actionClassId: z.cuid2(),
});

export type CreativeTriggerZodType = z.infer<typeof zCreativeTrigger>;

/**
 * One condition on the page, the visit or the device: `leftOperand` `operator` `rightOperand`. The operand names its family in `leftOperand.type` (`page`: `currentUrl`, `pageReferrer`, `entryReferrer`, `queryParam`; `visit`: `pagesViewed`, `uniquePagesViewed`, `timeOnSite`, `visitedUrls`; `device`: `deviceType`, `browser`, `screenWidth`), and each operand accepts only its own operators. `queryParam` names its parameter in `leftOperand.meta.key`. `isSet` and `isNotSet` take no `rightOperand`; list operators (`containsAnyOf`, `containsNoneOf`, and the `currentUrl`-only `pathIsAnyOf`, `pathIsNoneOf`, which compare exact page paths) take a non-empty list; numeric operands take a number of 0 or more (`uniquePagesViewed` at most 200); `deviceType` takes `phone`, `tablet` or `desktop`. A condition that breaks one of these rules answers **400**. Matching is case-insensitive.
 *
 */
export const zShowCondition = z.strictObject({
  id: z.cuid2(),
  leftOperand: z.strictObject({
    type: z.enum(["page", "visit", "device"]),
    value: z.enum([
      "currentUrl",
      "pageReferrer",
      "entryReferrer",
      "queryParam",
      "pagesViewed",
      "uniquePagesViewed",
      "timeOnSite",
      "visitedUrls",
      "deviceType",
      "browser",
      "screenWidth",
    ]),
    meta: z
      .strictObject({
        key: z.string().min(1).max(200),
      })
      .optional(),
  }),
  operator: z.enum([
    "equals",
    "doesNotEqual",
    "contains",
    "doesNotContain",
    "startsWith",
    "endsWith",
    "containsAnyOf",
    "containsNoneOf",
    "pathIsAnyOf",
    "pathIsNoneOf",
    "isGreaterThan",
    "isLessThan",
    "isGreaterThanOrEqual",
    "isLessThanOrEqual",
    "includes",
    "doesNotInclude",
    "isSet",
    "isNotSet",
  ]),
  rightOperand: z
    .strictObject({
      type: z.enum(["static"]),
      value: z.union([z.string().max(2048), z.number(), z.array(z.string().max(2048)).max(200)]),
    })
    .optional(),
});

export type ShowConditionZodType = z.infer<typeof zShowCondition>;

/**
 * A group of conditions inside the top-level group. Groups nest at most two levels deep.
 */
export const zShowConditionSubgroup = z.strictObject({
  id: z.cuid2(),
  connector: z.enum(["and", "or"]),
  conditions: z.array(zShowCondition).max(20),
});

export type ShowConditionSubgroupZodType = z.infer<typeof zShowConditionSubgroup>;

/**
 * Show when: the page, visit and device conditions that must hold, joined by `connector`. The same conditions surveys use. At most 20 conditions in all, groups nested at most two levels deep, and 10 240 characters of JSON; a set beyond those answers **400**. Empty groups are dropped on write, and a top-level group left empty is stored as `null` (always show).
 *
 */
export const zShowConditionGroup = z.strictObject({
  id: z.cuid2(),
  connector: z.enum(["and", "or"]),
  conditions: z.array(z.union([zShowCondition, zShowConditionSubgroup])).max(20),
});

export type ShowConditionGroupZodType = z.infer<typeof zShowConditionGroup>;

/**
 * When the creative shows. `showOn: pageView` shows it on every page view; `showOn: action` only when one of `triggers` fires, and publishing needs at least one. `triggers` must be empty with `pageView`. A creative never falls back to every page view. `showOn: creative` is for a Pop-up only: it opens only when a feedback button or a banner opens it, with empty `triggers` and `delaySeconds` 0. `conditions` (Show when) narrows `pageView` and `action`, and `displayPercentage` (Share of visitors) shows it to that share of visitors, each decided once and kept on every page; `null` means everyone.
 *
 */
export const zCreativeDistribution = z.strictObject({
  showOn: z.enum(["pageView", "action", "creative"]),
  triggers: z.array(zCreativeTrigger).max(20),
  conditions: zShowConditionGroup.nullable(),
  displayPercentage: z.number().gte(0.01).lte(100).nullable(),
  delaySeconds: z.int().gte(0).lte(3600).optional().default(0),
});

export type CreativeDistributionZodType = z.infer<typeof zCreativeDistribution>;

/**
 * When a published creative shows, to the minute. Before `startAt` it is `scheduled`; from `endAt` on it is `closed`. `null` leaves that side open. `endAt` must be after `startAt`, or the write answers **422**.
 */
export const zCreativeSchedule = z.strictObject({
  startAt: z.iso.datetime({ offset: true }).nullable(),
  endAt: z.iso.datetime({ offset: true }).nullable(),
});

export type CreativeScheduleZodType = z.infer<typeof zCreativeSchedule>;

/**
 * Something about the creative that needs attention; the list marks such rows with a warning icon. `destinationMissing`: it needs a Destination (a feedback button, a banner with a button, or a Pop-up with a button) and has none, or a Pop-up's survey item has no survey, for example after its survey was unlinked. `destinationNotAllowed`: its survey (for a Pop-up, also the survey it holds) can no longer be a Destination (it became Restricted, single-use or PIN-protected), so it would fail. `actionMissing`: it shows on an action but has none, so it never shows. New codes may be added.
 *
 */
export const zCreativeWarning = z.strictObject({
  code: z.enum(["destinationMissing", "destinationNotAllowed", "actionMissing"]),
  message: z.string(),
});

export type CreativeWarningZodType = z.infer<typeof zCreativeWarning>;

/**
 * Fields every creative carries, whatever its type. `type` selects the `content` and `styling` shape; see `CreativeResource`.
 */
export const zCreativeResourceBase = z.object({
  id: z.cuid2(),
  workspaceId: z.cuid2(),
  name: z.string(),
  type: zCreativeType,
  status: zCreativeStatus,
  displayStatus: zCreativeDisplayStatus,
  displayStatusReason: zCreativeDisplayStatusReason,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  archivedAt: z.iso.datetime({ offset: true }).nullable(),
  creator: z
    .strictObject({
      name: z.string(),
    })
    .nullable(),
  defaultLanguage: zLocaleCode,
  languages: z.array(zCreativeLanguage),
  autoSelectLanguage: z.boolean().nullable(),
  destination: zCreativeDestination.nullable(),
  distribution: zCreativeDistribution,
  schedule: zCreativeSchedule,
  warnings: z.array(zCreativeWarning),
});

export type CreativeResourceBaseZodType = z.infer<typeof zCreativeResourceBase>;

/**
 * Plain text per language, keyed by locale code. Must hold `defaultLanguage`; every other key must be declared in `languages`. A visitor whose language is missing sees the default language.
 */
export const zCreativeText = z.record(z.string(), z.string().max(200));

export type CreativeTextZodType = z.infer<typeof zCreativeText>;

/**
 * What a feedback button shows.
 */
export const zFeedbackButtonContent = z.strictObject({
  label: zCreativeText,
  icon: z.enum(["messageSquare", "messageCircle", "megaphone", "sparkles"]).nullable(),
});

export type FeedbackButtonContentZodType = z.infer<typeof zFeedbackButtonContent>;

/**
 * Where a feedback button sits: an edge of the page plus an offset along it, in percent, that places the button's centre. On the left and right edges the offset runs from the top; on the bottom edge, from the left. 50 centres the button on its edge. Near either end the button stops at the end of the edge instead, so it stays fully on screen: 0 puts its top (or left) end at the start of the edge and 100 its bottom (or right) end at the end.
 */
export const zFeedbackButtonPlacement = z.strictObject({
  edge: z.enum(["left", "right", "bottom"]),
  offset: z.int().gte(0).lte(100),
});

export type FeedbackButtonPlacementZodType = z.infer<typeof zFeedbackButtonPlacement>;

/**
 * A custom colour per appearance, `#rrggbb`, as the survey styling stores its colours. `light` applies in light appearance. `dark` applies when the visitor's appearance is dark; `null` (or absent) derives it as the theme describes.
 */
export const zCreativeColor = z.strictObject({
  light: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  dark: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullish(),
});

export type CreativeColorZodType = z.infer<typeof zCreativeColor>;

/**
 * Font size in px, per device. `phone` applies below 768 px viewport width; `null` there uses the `desktop` value, and `null` on `desktop` uses the creative's brand kit (see its theme).
 */
export const zCreativeFontSize = z.strictObject({
  desktop: z.int().gte(8).lte(72).nullable(),
  phone: z.int().gte(8).lte(72).nullable(),
});

export type CreativeFontSizeZodType = z.infer<typeof zCreativeFontSize>;

/**
 * Padding in px, per device. `phone` applies below 768 px viewport width; `null` there uses the `desktop` value, and `null` on `desktop` uses the creative's brand kit (see its theme).
 */
export const zCreativePadding = z.strictObject({
  desktop: z.int().gte(0).lte(64).nullable(),
  phone: z.int().gte(0).lte(64).nullable(),
});

export type CreativePaddingZodType = z.infer<typeof zCreativePadding>;

/**
 * The feedback button's custom styles. With `customStyles` off the button follows its brand kit (the survey button): the kit of the survey it opens, or the Workspace default kit when it opens a link or has no destination. The values below are then kept but not applied. With it on, each value overrides the kit's; `null` keeps the kit's value. A colour has a `light` value and an optional `dark` one for the visitor's dark appearance. Without a `dark` value: when the background or the text colour is set, both keep their light values in dark appearance so their contrast holds, a background set without a text colour gets readable text (`#0f172a` or `#ffffff`) in each appearance, and a border keeps its light value. Colours left to the kit follow its dark palette when the visitor's appearance is dark. Sizes and the position apply in both appearances.
 *
 */
export const zFeedbackButtonTheme = z.strictObject({
  customStyles: z.boolean(),
  backgroundColor: zCreativeColor.nullable(),
  textColor: zCreativeColor.nullable(),
  borderColor: zCreativeColor.nullable(),
  borderRadius: z.int().gte(0).lte(100).nullable(),
  fontWeight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).nullable(),
  fontSize: zCreativeFontSize,
  paddingX: zCreativePadding,
  paddingY: zCreativePadding,
  pageFont: z.boolean().nullish(),
  customCss: zCustomCssInput.nullish(),
});

export type FeedbackButtonThemeZodType = z.infer<typeof zFeedbackButtonTheme>;

/**
 * A feedback button's position and custom styles. The position applies whether or not custom styles are on.
 */
export const zFeedbackButtonStyling = z.strictObject({
  position: z.strictObject({
    desktop: zFeedbackButtonPlacement,
    phone: zFeedbackButtonPlacement.nullable(),
  }),
  theme: zFeedbackButtonTheme,
});

export type FeedbackButtonStylingZodType = z.infer<typeof zFeedbackButtonStyling>;

/**
 * A feedback button.
 */
export const zFeedbackButtonCreative = z.strictObject({
  id: z.cuid2(),
  workspaceId: z.cuid2(),
  name: z.string(),
  type: z.enum(["feedbackButton"]),
  status: zCreativeStatus,
  displayStatus: zCreativeDisplayStatus,
  displayStatusReason: zCreativeDisplayStatusReason,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  archivedAt: z.iso.datetime({ offset: true }).nullable(),
  creator: z
    .strictObject({
      name: z.string(),
    })
    .nullable(),
  defaultLanguage: zLocaleCode,
  languages: z.array(zCreativeLanguage),
  autoSelectLanguage: z.boolean().nullable(),
  destination: zCreativeDestination.nullable(),
  distribution: zCreativeDistribution,
  schedule: zCreativeSchedule,
  warnings: z.array(zCreativeWarning),
  content: zFeedbackButtonContent,
  styling: zFeedbackButtonStyling,
});

export type FeedbackButtonCreativeZodType = z.infer<typeof zFeedbackButtonCreative>;

/**
 * One stretch of banner text with the same formatting. Banner text is stored and delivered as runs, never as HTML, so it can't carry markup, scripts or images.
 *
 * `href` makes the run a link. Allowed: `https://` and `http://` URLs with a real host (the same rule as a link Destination's `url`, so `https://example.` is refused), `mailto:` and `tel:` links, and root-relative paths (`/open-enrollment`), which resolve on whichever site shows the banner.
 *
 */
export const zCreativeTextRun = z.strictObject({
  text: z.string().min(1).max(2000),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  href: z
    .string()
    .max(2048)
    .regex(
      /^(?:https?:\/\/(?:[^\s\/?#@]+@)?(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\]|(?:[^\s\/\\?#@:.\[\]]+\.)+[^\s\/\\?#@:.\[\]\d][^\s\/\\?#@:.\[\]]+)(?::\d{1,5})?(?:[\/?#]\S*)?|(?:mailto:|tel:|\/(?!\/))\S*)$/
    )
    .optional(),
});

export type CreativeTextRunZodType = z.infer<typeof zCreativeTextRun>;

/**
 * Formatted text per language, keyed by locale code: each value is the text as a list of runs. Must hold `defaultLanguage`; every other key must be declared in `languages`.
 */
export const zCreativeRichText = z.record(z.string(), z.array(zCreativeTextRun).max(100));

export type CreativeRichTextZodType = z.infer<typeof zCreativeRichText>;

/**
 * The button inside a banner. Pressing it opens the creative's Destination.
 */
export const zBannerButton = z.strictObject({
  label: zCreativeText,
});

export type BannerButtonZodType = z.infer<typeof zBannerButton>;

/**
 * What a banner shows.
 */
export const zBannerContent = z.strictObject({
  message: zCreativeRichText,
  button: zBannerButton.nullable(),
  dismissible: z.boolean(),
  accessibleName: zCreativeText.nullable(),
});

export type BannerContentZodType = z.infer<typeof zBannerContent>;

/**
 * A banner at the top of the page, either `inPage` (in the page flow, scrolling away with it) or `overlay` (fixed and always visible).
 */
export const zBannerTopPlacement = z.strictObject({
  placement: z.enum(["top"]),
  layout: z.enum(["inPage", "overlay"]),
});

export type BannerTopPlacementZodType = z.infer<typeof zBannerTopPlacement>;

/**
 * A banner at the bottom of the page, which is always `overlay`.
 */
export const zBannerBottomPlacement = z.strictObject({
  placement: z.enum(["bottom"]),
  layout: z.enum(["overlay"]),
});

export type BannerBottomPlacementZodType = z.infer<typeof zBannerBottomPlacement>;

/**
 * Where a banner sits and how it lays out. A bottom banner is always an overlay.
 */
export const zBannerPlacement = z.discriminatedUnion("placement", [
  zBannerTopPlacement.extend({ placement: z.literal("top") }),
  zBannerBottomPlacement.extend({ placement: z.literal("bottom") }),
]);

export type BannerPlacementZodType = z.infer<typeof zBannerPlacement>;

/**
 * The banner's custom styles. With `customStyles` off the banner follows its brand kit (the survey card, with the survey button inside): the kit of the survey it opens, or the Workspace default kit when it opens a link or has no destination. The values below are then kept but not applied. With it on, each value overrides the kit's; `null` keeps the kit's value. A colour has a `light` value and an optional `dark` one for the visitor's dark appearance. Without a `dark` value: when the background or the text colour is set, both keep their light values in dark appearance so their contrast holds, a background set without a text colour gets readable text (`#0f172a` or `#ffffff`) in each appearance, and a border keeps its light value. Colours left to the kit follow its dark palette when the visitor's appearance is dark. Sizes and the position apply in both appearances. The banner's button always looks like the kit's survey button.
 *
 */
export const zBannerTheme = z.strictObject({
  customStyles: z.boolean(),
  backgroundColor: zCreativeColor.nullable(),
  textColor: zCreativeColor.nullable(),
  borderColor: zCreativeColor.nullable(),
  fontWeight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).nullable(),
  fontSize: zCreativeFontSize,
  paddingX: zCreativePadding,
  paddingY: zCreativePadding,
  pageFont: z.boolean().nullish(),
  customCss: zCustomCssInput.nullish(),
});

export type BannerThemeZodType = z.infer<typeof zBannerTheme>;

/**
 * A banner's position and custom styles. The position applies whether or not custom styles are on.
 */
export const zBannerStyling = z.strictObject({
  position: z.strictObject({
    desktop: zBannerPlacement,
    phone: zBannerPlacement.nullable(),
  }),
  theme: zBannerTheme,
});

export type BannerStylingZodType = z.infer<typeof zBannerStyling>;

/**
 * A banner.
 */
export const zBannerCreative = z.strictObject({
  id: z.cuid2(),
  workspaceId: z.cuid2(),
  name: z.string(),
  type: z.enum(["banner"]),
  status: zCreativeStatus,
  displayStatus: zCreativeDisplayStatus,
  displayStatusReason: zCreativeDisplayStatusReason,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  archivedAt: z.iso.datetime({ offset: true }).nullable(),
  creator: z
    .strictObject({
      name: z.string(),
    })
    .nullable(),
  defaultLanguage: zLocaleCode,
  languages: z.array(zCreativeLanguage),
  autoSelectLanguage: z.boolean().nullable(),
  destination: zCreativeDestination.nullable(),
  distribution: zCreativeDistribution,
  schedule: zCreativeSchedule,
  warnings: z.array(zCreativeWarning),
  content: zBannerContent,
  styling: zBannerStyling,
});

export type BannerCreativeZodType = z.infer<typeof zBannerCreative>;

/**
 * No background of its own; the Pop-up's background shows through.
 */
export const zPopupSectionBackgroundNone = z.strictObject({
  type: z.enum(["none"]),
});

export type PopupSectionBackgroundNoneZodType = z.infer<typeof zPopupSectionBackgroundNone>;

/**
 * A colour background, with an optional dark value.
 */
export const zPopupSectionBackgroundColor = z.strictObject({
  type: z.enum(["color"]),
  color: zCreativeColor,
});

export type PopupSectionBackgroundColorZodType = z.infer<typeof zPopupSectionBackgroundColor>;

/**
 * A photo background. `url` must be a file uploaded to this Formbricks instance for the creative's workspace (`/storage/{workspaceId}/public/…`, relative or on this instance's URL); an external URL or a `data:` URL answers **422**. The file is served with the type its extension names. As a further check, every write that adds a `url` the creative did not have before, a draft included, reads its first bytes. It answers **422** when the file is missing, over 5 MB, or not a PNG, JPEG, WebP or GIF image of that type, and **502** when storage can't be reached. Only a `url` the creative already has, written exactly the same, skips the check: the same file under another spelling (relative instead of absolute) is checked again.
 */
export const zPopupSectionBackgroundPhoto = z.strictObject({
  type: z.enum(["photo"]),
  url: z.string().min(1).max(2048),
});

export type PopupSectionBackgroundPhotoZodType = z.infer<typeof zPopupSectionBackgroundPhoto>;

/**
 * A Section's background: none, a colour or a photo.
 */
export const zPopupSectionBackground = z.discriminatedUnion("type", [
  zPopupSectionBackgroundNone.extend({ type: z.literal("none") }),
  zPopupSectionBackgroundColor.extend({ type: z.literal("color") }),
  zPopupSectionBackgroundPhoto.extend({ type: z.literal("photo") }),
]);

export type PopupSectionBackgroundZodType = z.infer<typeof zPopupSectionBackground>;

/**
 * An image. `source: brandKitLogo` shows the logo of the Pop-up's brand kit and takes `url: null`; `source: upload` shows `url`, a file uploaded to this Formbricks instance for the creative's workspace (`/storage/{workspaceId}/public/…`, relative or on this instance's URL). An external URL or a `data:` URL answers **422**. The file is served with the type its extension names. As a further check, every write that adds a `url` the creative did not have before, a draft included, reads its first bytes. It answers **422** when the file is missing, over 5 MB, or not a PNG, JPEG, WebP or GIF image of that type, and **502** when storage can't be reached. Only a `url` the creative already has, written exactly the same, skips the check: the same file under another spelling (relative instead of absolute) is checked again. Publishing needs a `url` for an upload.
 */
export const zPopupItemImage = z.strictObject({
  id: z.string().min(1).max(64),
  type: z.enum(["image"]),
  source: z.enum(["brandKitLogo", "upload"]),
  url: z.string().min(1).max(2048).nullable(),
  width: z.enum(["small", "medium", "full"]),
  alt: zCreativeText.nullable(),
});

export type PopupItemImageZodType = z.infer<typeof zPopupItemImage>;

/**
 * A headline, plain text on one line.
 */
export const zPopupItemHeadline = z.strictObject({
  id: z.string().min(1).max(64),
  type: z.enum(["headline"]),
  text: zCreativeText,
});

export type PopupItemHeadlineZodType = z.infer<typeof zPopupItemHeadline>;

/**
 * Formatted text, as a banner's message: bold, italic, underline and links. At most 2 000 characters per language across all its runs (**422** otherwise).
 */
export const zPopupItemText = z.strictObject({
  id: z.string().min(1).max(64),
  type: z.enum(["text"]),
  text: zCreativeRichText,
});

export type PopupItemTextZodType = z.infer<typeof zPopupItemText>;

/**
 * Where the survey the Pop-up holds runs, from its first card to its ending. The survey must be an Intercept survey (`type: app`) of the creative's workspace, visible to the whole workspace, and neither single-use nor PIN-protected (**422** otherwise). `null` while none is chosen; publishing needs one. A Pop-up with a survey item has no `destination`.
 */
export const zPopupItemSurvey = z.strictObject({
  id: z.string().min(1).max(64),
  type: z.enum(["survey"]),
  surveyId: z.cuid2().nullable(),
  surveyName: z.string().nullish(),
});

export type PopupItemSurveyZodType = z.infer<typeof zPopupItemSurvey>;

/**
 * A button that opens the creative's `destination`, a survey or a link. Publishing needs a default-language label and a `destination`.
 */
export const zPopupItemButton = z.strictObject({
  id: z.string().min(1).max(64),
  type: z.enum(["button"]),
  label: zCreativeText,
});

export type PopupItemButtonZodType = z.infer<typeof zPopupItemButton>;

/**
 * One content item of a Section: an image, a headline, a text, the survey the Pop-up holds or its button. `id` is unique among the Pop-up's Sections and content items.
 */
export const zPopupItem = z.discriminatedUnion("type", [
  zPopupItemImage.extend({ type: z.literal("image") }),
  zPopupItemHeadline.extend({ type: z.literal("headline") }),
  zPopupItemText.extend({ type: z.literal("text") }),
  zPopupItemSurvey.extend({ type: z.literal("survey") }),
  zPopupItemButton.extend({ type: z.literal("button") }),
]);

export type PopupItemZodType = z.infer<typeof zPopupItem>;

/**
 * A band of a Pop-up that holds its content items, one above the other. Sections stack and do not nest.
 */
export const zPopupSection = z.strictObject({
  id: z.string().min(1).max(64),
  background: zPopupSectionBackground,
  contentPosition: z.enum(["left", "middle", "right"]),
  contentBackground: zCreativeColor.nullable(),
  items: z.array(zPopupItem).min(0).max(10),
});

export type PopupSectionZodType = z.infer<typeof zPopupSection>;

/**
 * What a Pop-up shows: Sections stacked one above the other, each holding content items. A Pop-up holds at most one `survey` item or at most one `button` item, never both (**422** otherwise). Publishing needs at least one content item and a default-language `headline` item or `accessibleName`.
 */
export const zPopupContent = z.strictObject({
  accessibleName: zCreativeText.nullable(),
  sections: z.array(zPopupSection).min(1).max(10),
});

export type PopupContentZodType = z.infer<typeof zPopupContent>;

/**
 * The Pop-up's custom styles. With `customStyles` off the frame follows its brand kit (the survey card's look); the values below are then kept but not applied. With it on, each value overrides the kit's; `null` keeps the kit's value. A colour has a `light` value and an optional `dark` one for the visitor's dark appearance. The Pop-up's button always looks like the kit's survey button.
 *
 */
export const zPopupTheme = z.strictObject({
  customStyles: z.boolean(),
  backgroundColor: zCreativeColor.nullable(),
  textColor: zCreativeColor.nullable(),
  borderColor: zCreativeColor.nullable(),
  borderRadius: z.int().gte(0).lte(100).nullable(),
  padding: zCreativePadding,
  pageFont: z.boolean().nullish(),
  customCss: zCustomCssInput.nullish(),
});

export type PopupThemeZodType = z.infer<typeof zPopupTheme>;

/**
 * A Pop-up's brand kit, size, backdrop and custom styles. The width, the backdrop and `closeOnClickOutside` apply whether or not custom styles are on.
 */
export const zPopupStyling = z.strictObject({
  brandKitId: z.cuid2().optional(),
  width: z.int().gte(320).lte(1200),
  overlay: z.enum(["none", "light", "dark"]),
  overlayColor: z
    .string()
    .regex(/^#(?:[A-Fa-f0-9]{3}|[A-Fa-f0-9]{6})$/)
    .nullable(),
  overlayOpacity: z.int().gte(10).lte(100).nullable(),
  closeOnClickOutside: z.boolean(),
  theme: zPopupTheme,
});

export type PopupStylingZodType = z.infer<typeof zPopupStyling>;

/**
 * A Pop-up.
 */
export const zPopupCreative = z.strictObject({
  id: z.cuid2(),
  workspaceId: z.cuid2(),
  name: z.string(),
  type: z.enum(["popup"]),
  status: zCreativeStatus,
  displayStatus: zCreativeDisplayStatus,
  displayStatusReason: zCreativeDisplayStatusReason,
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  archivedAt: z.iso.datetime({ offset: true }).nullable(),
  creator: z
    .strictObject({
      name: z.string(),
    })
    .nullable(),
  defaultLanguage: zLocaleCode,
  languages: z.array(zCreativeLanguage),
  autoSelectLanguage: z.boolean().nullable(),
  destination: zCreativeDestination.nullable(),
  distribution: zCreativeDistribution,
  schedule: zCreativeSchedule,
  warnings: z.array(zCreativeWarning),
  content: zPopupContent,
  styling: zPopupStyling,
});

export type PopupCreativeZodType = z.infer<typeof zPopupCreative>;

/**
 * A creative: a page element the web SDK renders on the customer's site next to surveys, with its own content, look, display rules and schedule. `type` selects the `content` and `styling` shape: switch on it.
 *
 * The writable groups are `name`, `status`, `defaultLanguage` with `languages`, `autoSelectLanguage`, `content`, `styling`, `destination`, `distribution` and `schedule`; a `PATCH` replaces each group it sends as a whole. `displayStatus`, `displayStatusReason`, `warnings`, the timestamps, `creator` and `destination.opensAs` are read-only.
 *
 */
export const zCreativeResource = z.discriminatedUnion("type", [
  zFeedbackButtonCreative.extend({ type: z.literal("feedbackButton") }),
  zBannerCreative.extend({ type: z.literal("banner") }),
  zPopupCreative.extend({ type: z.literal("popup") }),
]);

export type CreativeResourceZodType = z.infer<typeof zCreativeResource>;

/**
 * The list `meta` for creatives — pagination only.
 */
export const zCreativeListMeta = z.strictObject({
  limit: z.int().gte(1),
  nextCursor: z.string().nullable(),
});

export type CreativeListMetaZodType = z.infer<typeof zCreativeListMeta>;

/**
 * A language the creative's texts are written in. Every non-default locale key used in `content` must be declared here. The workspace language is created when it doesn't exist yet.
 */
export const zCreativeLanguageInput = z.strictObject({
  code: zLocaleCode,
  enabled: z.boolean(),
});

export type CreativeLanguageInputZodType = z.infer<typeof zCreativeLanguageInput>;

/**
 * Open a survey. It must be in the creative's workspace, visible to the whole workspace (never Restricted, and no visibility change pending), and neither single-use nor PIN-protected; anything else answers **422**. Email verification is fine.
 */
export const zCreativeSurveyDestinationInput = z.strictObject({
  type: z.enum(["survey"]),
  surveyId: z.cuid2(),
});

export type CreativeSurveyDestinationInputZodType = z.infer<typeof zCreativeSurveyDestinationInput>;

/**
 * Open an `http` or `https` link in a new tab.
 */
export const zCreativeLinkDestinationInput = z.strictObject({
  type: z.enum(["link"]),
  url: z
    .string()
    .max(2048)
    .regex(
      /^https?:\/\/(?:[^\s\/?#@]+@)?(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\]|(?:[^\s\/\\?#@:.\[\]]+\.)+[^\s\/\\?#@:.\[\]\d][^\s\/\\?#@:.\[\]]+)(?::\d{1,5})?(?:[\/?#]\S*)?$/
    ),
});

export type CreativeLinkDestinationInputZodType = z.infer<typeof zCreativeLinkDestinationInput>;

/**
 * Open a Pop-up. Only a feedback button or a banner can open one; it must be a Pop-up of the creative's workspace, not archived and not the creative itself (**422** otherwise). A press always opens it, whatever its own show rules say.
 */
export const zCreativePopupDestinationInput = z.strictObject({
  type: z.enum(["popup"]),
  popupId: z.cuid2(),
});

export type CreativePopupDestinationInputZodType = z.infer<typeof zCreativePopupDestinationInput>;

/**
 * What the creative opens when pressed: a survey, a link or, for a feedback button or a banner, a Pop-up. A creative opens exactly one Destination; many creatives may open the same survey or Pop-up. A Pop-up's Destination is what its button opens: a survey or a link, never a Pop-up.
 */
export const zCreativeDestinationInput = z.discriminatedUnion("type", [
  zCreativeSurveyDestinationInput.extend({ type: z.literal("survey") }),
  zCreativeLinkDestinationInput.extend({ type: z.literal("link") }),
  zCreativePopupDestinationInput.extend({ type: z.literal("popup") }),
]);

export type CreativeDestinationInputZodType = z.infer<typeof zCreativeDestinationInput>;

/**
 * Fields every create request takes, whatever the type. `type` selects the `content` and `styling` shape; see `CreateCreativeRequest`.
 */
export const zCreateCreativeRequestBase = z.object({
  workspaceId: z.cuid2(),
  name: z.string().min(1).max(255),
  type: zCreativeType,
  status: z.enum(["draft", "inProgress", "paused", "completed"]).optional().default("draft"),
  defaultLanguage: z
    .string()
    .regex(/^[a-z]{2}(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/)
    .optional()
    .default("en-US"),
  languages: z.array(zCreativeLanguageInput).max(50).optional(),
  autoSelectLanguage: z.boolean().nullish().default(null),
  destination: zCreativeDestinationInput.nullish(),
  distribution: zCreativeDistribution.optional(),
  schedule: zCreativeSchedule.optional(),
});

export type CreateCreativeRequestBaseZodType = z.infer<typeof zCreateCreativeRequestBase>;

/**
 * Create a feedback button.
 */
export const zCreateFeedbackButtonCreativeRequest = z.strictObject({
  workspaceId: z.cuid2(),
  name: z.string().min(1).max(255),
  type: z.enum(["feedbackButton"]),
  status: z.enum(["draft", "inProgress", "paused", "completed"]).optional().default("draft"),
  defaultLanguage: z
    .string()
    .regex(/^[a-z]{2}(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/)
    .optional()
    .default("en-US"),
  languages: z.array(zCreativeLanguageInput).max(50).optional(),
  autoSelectLanguage: z.boolean().nullish().default(null),
  destination: zCreativeDestinationInput.nullish(),
  distribution: zCreativeDistribution.optional(),
  schedule: zCreativeSchedule.optional(),
  content: zFeedbackButtonContent,
  styling: zFeedbackButtonStyling.optional(),
});

export type CreateFeedbackButtonCreativeRequestZodType = z.infer<typeof zCreateFeedbackButtonCreativeRequest>;

/**
 * Create a banner.
 */
export const zCreateBannerCreativeRequest = z.strictObject({
  workspaceId: z.cuid2(),
  name: z.string().min(1).max(255),
  type: z.enum(["banner"]),
  status: z.enum(["draft", "inProgress", "paused", "completed"]).optional().default("draft"),
  defaultLanguage: z
    .string()
    .regex(/^[a-z]{2}(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/)
    .optional()
    .default("en-US"),
  languages: z.array(zCreativeLanguageInput).max(50).optional(),
  autoSelectLanguage: z.boolean().nullish().default(null),
  destination: zCreativeDestinationInput.nullish(),
  distribution: zCreativeDistribution.optional(),
  schedule: zCreativeSchedule.optional(),
  content: zBannerContent,
  styling: zBannerStyling.optional(),
});

export type CreateBannerCreativeRequestZodType = z.infer<typeof zCreateBannerCreativeRequest>;

/**
 * Create a Pop-up.
 */
export const zCreatePopupCreativeRequest = z.strictObject({
  workspaceId: z.cuid2(),
  name: z.string().min(1).max(255),
  type: z.enum(["popup"]),
  status: z.enum(["draft", "inProgress", "paused", "completed"]).optional().default("draft"),
  defaultLanguage: z
    .string()
    .regex(/^[a-z]{2}(?:-[A-Z][a-z]{3})?-[A-Z]{2}$/)
    .optional()
    .default("en-US"),
  languages: z.array(zCreativeLanguageInput).max(50).optional(),
  autoSelectLanguage: z.boolean().nullish().default(null),
  destination: zCreativeDestinationInput.nullish(),
  distribution: zCreativeDistribution.optional(),
  schedule: zCreativeSchedule.optional(),
  content: zPopupContent.optional(),
  styling: zPopupStyling.optional(),
});

export type CreatePopupCreativeRequestZodType = z.infer<typeof zCreatePopupCreativeRequest>;

/**
 * A new creative. `type` selects the `content` and `styling` shape and can never change afterwards. Unknown fields are rejected with **400**.
 */
export const zCreateCreativeRequest = z.discriminatedUnion("type", [
  zCreateFeedbackButtonCreativeRequest.extend({ type: z.literal("feedbackButton") }),
  zCreateBannerCreativeRequest.extend({ type: z.literal("banner") }),
  zCreatePopupCreativeRequest.extend({ type: z.literal("popup") }),
]);

export type CreateCreativeRequestZodType = z.infer<typeof zCreateCreativeRequest>;

/**
 * The survey whose creatives to pause, and the workspace it belongs to. Unknown fields are rejected with **400**.
 */
export const zPauseCreativesRequest = z.strictObject({
  workspaceId: z.cuid2(),
  surveyId: z.cuid2(),
});

export type PauseCreativesRequestZodType = z.infer<typeof zPauseCreativesRequest>;

/**
 * The creatives one `POST /api/v3/creatives/pause` paused.
 */
export const zPausedCreatives = z.strictObject({
  paused: z.int().gte(0),
  creativeIds: z.array(z.cuid2()),
});

export type PausedCreativesZodType = z.infer<typeof zPausedCreatives>;

/**
 * Changes to a creative. Each top-level field is a group that **replaces** the stored one as a whole: send the complete `content`, `styling`, `destination`, `distribution` or `schedule` you want, and omit a group to leave it untouched. `defaultLanguage` and `languages` replace the languages; the stored texts must still fit them, so send `content` alongside when they no longer do.
 *
 * `content` and `styling` must have the shape of the creative's own `type`, which never changes; `type` itself is not accepted. Publish, pause, close and reopen by setting `status`. Unknown fields are rejected with **400**.
 *
 */
export const zPatchCreativeRequest = z.strictObject({
  name: z.string().min(1).max(255).optional(),
  status: zCreativeStatus.optional(),
  defaultLanguage: zLocaleCode.optional(),
  languages: z.array(zCreativeLanguageInput).max(50).optional(),
  autoSelectLanguage: z.boolean().nullish(),
  content: z.union([zFeedbackButtonContent, zBannerContent, zPopupContent]).optional(),
  styling: z.union([zFeedbackButtonStyling, zBannerStyling, zPopupStyling]).optional(),
  destination: zCreativeDestinationInput.nullish(),
  distribution: zCreativeDistribution.optional(),
  schedule: zCreativeSchedule.optional(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

export type PatchCreativeRequestZodType = z.infer<typeof zPatchCreativeRequest>;

/**
 * Impressions, Clicks and Click rate (Clicks divided by Impressions; `null` without Impressions).
 */
export const zCreativeStatsCounts = z.strictObject({
  impressions: z.int().gte(0),
  clicks: z.int().gte(0),
  clickRate: z.number().gte(0).nullable(),
});

export type CreativeStatsCountsZodType = z.infer<typeof zCreativeStatsCounts>;

/**
 * One UTC day's counts.
 */
export const zCreativeStatsDay = z.strictObject({
  date: z.iso.date(),
  impressions: z.int().gte(0),
  clicks: z.int().gte(0),
  clickRate: z.number().gte(0).nullable(),
});

export type CreativeStatsDayZodType = z.infer<typeof zCreativeStatsDay>;

/**
 * One page's counts over the range.
 */
export const zCreativeStatsPage = z.strictObject({
  page: z.string(),
  impressions: z.int().gte(0),
  clicks: z.int().gte(0),
  clickRate: z.number().gte(0).nullable(),
});

export type CreativeStatsPageZodType = z.infer<typeof zCreativeStatsPage>;

/**
 * One device type's counts over the range.
 */
export const zCreativeStatsDevice = z.strictObject({
  deviceType: z.enum(["phone", "tablet", "desktop"]),
  impressions: z.int().gte(0),
  clicks: z.int().gte(0),
  clickRate: z.number().gte(0).nullable(),
});

export type CreativeStatsDeviceZodType = z.infer<typeof zCreativeStatsDevice>;

/**
 * A creative's Impressions and Clicks over a range of UTC days. An **Impression** is one page view on which the creative showed (showing it again on the same page adds none; a new page, a single-page-app route change included, does). A **Click** is one press that opened its Destination; dismissing a banner, or pressing while its survey is already open, isn't one. `clickRate` is Clicks divided by Impressions, as a fraction (`0.05` is 5 %), or `null` without Impressions.
 *
 * `totals` and every breakdown count the same events, so `days`, `pages` and `devices` each add up to `totals`.
 *
 */
export const zCreativeStats = z.strictObject({
  creativeId: z.cuid2(),
  from: z.iso.date(),
  to: z.iso.date(),
  groupBy: z.enum(["page", "device"]).nullable(),
  totals: zCreativeStatsCounts,
  days: z.array(zCreativeStatsDay),
  pages: z.array(zCreativeStatsPage).optional(),
  devices: z.array(zCreativeStatsDevice).optional(),
});

export type CreativeStatsZodType = z.infer<typeof zCreativeStats>;

/**
 * A contact directory: the shared set of contacts, attribute keys and segments that every workspace linked to it uses (ADR 0096). The resource describes the directory itself and never carries its contacts, only how many it holds.
 */
export const zContactDirectoryResource = z.strictObject({
  id: z.cuid2(),
  organizationId: z.cuid2(),
  name: z.string().min(1),
  matchingKey: z.enum(["email", "userId"]),
  isArchived: z.boolean(),
  workspaces: z.array(
    z.strictObject({
      id: z.cuid2(),
      name: z.string(),
    })
  ),
  contactCount: z.int().gte(0),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type ContactDirectoryResourceZodType = z.infer<typeof zContactDirectoryResource>;

/**
 * The list `meta` for contact directories — pagination only.
 */
export const zContactDirectoryListMeta = z.strictObject({
  limit: z.int().gte(1),
  nextCursor: z.string().nullable(),
});

export type ContactDirectoryListMetaZodType = z.infer<typeof zContactDirectoryListMeta>;

/**
 * A contact directory to create in the organization, with its matching key and, optionally, the workspaces that use it from the start. It starts with the default attribute keys (`userId`, `email`, `firstName`, `lastName`, `language`) and no contacts.
 *
 * `name` is trimmed, and unique in the organization whatever its case: a name another directory holds answers **409** `contact_directory_name_taken`. At most 100 characters, not blank, without U+0000 (**400**). `matchingKey` is the attribute contacts are matched on when they are added or imported; it never changes once the directory exists.
 *
 * `workspaceIds` (at most 1 000) need **manage** on each workspace; an unknown workspace, one of another organization, and one you can't manage answer **403**. A workspace may use only one contact directory: one that already uses another answers **409** `contact_directory_workspace_in_other_directory`, never moving it. Leave it out, or send `[]`, to create a directory no workspace uses yet; link workspaces later.
 *
 */
export const zCreateContactDirectoryRequest = z.strictObject({
  organizationId: z.cuid2(),
  name: z.string().min(1).max(100),
  matchingKey: z.enum(["email", "userId"]),
  workspaceIds: z.array(z.cuid2()).max(1000).optional(),
});

export type CreateContactDirectoryRequestZodType = z.infer<typeof zCreateContactDirectoryRequest>;

/**
 * Renames a contact directory. `name` is the only field a PATCH changes; an empty body changes nothing and answers the directory as it is. The rules of `CreateContactDirectoryRequest` apply to the name.
 *
 * `matchingKey` and `isArchived` are accepted only so a directory read with GET can be sent back: echoing the value the directory holds changes nothing, and any other value answers **422** `read_only_field`. The matching key never changes once the directory exists; archive and restore have their own endpoints (**POST …/archive**, **POST …/restore**). Workspaces are linked and unlinked on their own endpoints too.
 *
 * The body is strict: send only `name`, `matchingKey`, `isArchived` and `expectedUpdatedAt`; any other field of the GET response answers **400**. Copy the directory's `updatedAt` into `expectedUpdatedAt` for a stale-write check.
 *
 */
export const zPatchContactDirectoryRequest = z.strictObject({
  name: z.string().min(1).max(100).optional(),
  matchingKey: z.enum(["email", "userId"]).optional(),
  isArchived: z.boolean().optional(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

export type PatchContactDirectoryRequestZodType = z.infer<typeof zPatchContactDirectoryRequest>;

/**
 * A survey that stops reaching anyone when its workspace is unlinked from the contact directory: an app survey, not archived, in progress or scheduled, whose segment (saved or its own) has at least one filter.
 */
export const zContactDirectoryTargetedSurvey = z.strictObject({
  id: z.cuid2(),
  name: z.string(),
  status: z.enum(["inProgress", "paused"]),
});

export type ContactDirectoryTargetedSurveyZodType = z.infer<typeof zContactDirectoryTargetedSurvey>;

/**
 * One linked workspace's surveys that target the contact directory: the first 100 by name among those you can read, and how many there are. A survey you can't read elsewhere (in a workspace you have no read access to, or a restricted survey not shared with you) is never listed or named; it is only counted, in `hiddenCount`.
 */
export const zContactDirectoryWorkspaceTargetedSurveys = z.strictObject({
  workspaceId: z.cuid2(),
  surveys: z.array(zContactDirectoryTargetedSurvey).max(100),
  totalCount: z.int().gte(0),
  hiddenCount: z.int().gte(0),
});

export type ContactDirectoryWorkspaceTargetedSurveysZodType = z.infer<
  typeof zContactDirectoryWorkspaceTargetedSurveys
>;

/**
 * The surveys that target a contact directory, grouped by linked workspace: what unlinking each workspace would cut off. Every linked workspace has an entry, ordered by workspace name, with an empty list when none of its surveys targets the directory.
 */
export const zContactDirectoryTargetedSurveys = z.strictObject({
  workspaces: z.array(zContactDirectoryWorkspaceTargetedSurveys),
});

export type ContactDirectoryTargetedSurveysZodType = z.infer<typeof zContactDirectoryTargetedSurveys>;

/**
 * A workspace contact as the Contacts table renders it. `userId`, `email`, `firstName` and `lastName` are lifted out of `attributes` for convenience and are `null` when the contact has no value for them. `attributes` lists every attribute the contact has a value row for, ordered by `key`; a key the contact has no row for is absent.
 *
 */
export const zContactResource = z.strictObject({
  id: z.cuid2(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  userId: z.string().nullable(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  attributes: z.array(
    z.strictObject({
      key: z.string(),
      name: z.string().nullable(),
      dataType: z.enum(["string", "number", "date"]),
      value: z.string(),
    })
  ),
});

export type ContactResourceZodType = z.infer<typeof zContactResource>;

/**
 * Attribute values keyed by attribute key: a string, or a JSON number for a `number` key. At most 250 keys. A string over 500 characters is stored cut to its first 500 characters, except a `userId` or `email`, which is refused with 400 instead.
 */
export const zContactAttributesInput = z.record(z.string(), z.union([z.string().max(10000), z.number()]));

export type ContactAttributesInputZodType = z.infer<typeof zContactAttributesInput>;

/**
 * A contact to create in the contact directory, as its attribute values **keyed by attribute key** (`ContactAttributeKeyResource.key`).
 *
 * The directory's matching key (`matchingKey`: `email` or `userId`) is required, with a non-empty value; without it the request answers **422** naming it. Every key must already exist in the directory (create new keys with the attribute key endpoints); an unknown key answers **422** with `invalid_reference`. A value follows its key's `dataType`: a string for `string`, a JSON number for `number`, an ISO 8601 date or date-time string for `date`; another type answers **422** naming the key.
 *
 * `email` and `userId` are unique within the directory: a value another contact already holds answers **409** `contact_attribute_value_taken`, naming the attribute in `details.attribute`. `userId` keeps its name in v3.
 *
 * At most 250 attributes, keys of at most 255 characters and string values of at most 10 000 characters; a value can't contain U+0000. A breach answers **400**.
 *
 */
export const zCreateContactRequest = z.strictObject({
  attributes: zContactAttributesInput,
});

export type CreateContactRequestZodType = z.infer<typeof zCreateContactRequest>;

/**
 * Attribute values to set, keyed by attribute key: a string, or a JSON number for a `number` key; `null` removes the contact's value for that key. At most 250 keys.
 */
export const zPatchContactAttributesInput = z.record(
  z.string(),
  z.union([z.string().max(10000), z.number()]).nullable()
);

export type PatchContactAttributesInputZodType = z.infer<typeof zPatchContactAttributesInput>;

/**
 * Changes a contact's attribute values. A merge over the keys sent: a key left out keeps its value, a key sent with a value sets it, and a key sent with `null` removes the contact's value for it. An empty `attributes` changes nothing.
 *
 * The rules of `CreateContactRequest` apply to every value sent: an unknown key answers **422** with `invalid_reference`, a value of the wrong type **422** naming the key, and an `email` or `userId` another contact of the directory holds **409** `contact_attribute_value_taken`, naming the attribute in `details.attribute`. The directory's matching key can be changed but not removed: `null` or an empty value for it answers **422**.
 *
 */
export const zPatchContactRequest = z.strictObject({
  attributes: zPatchContactAttributesInput,
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

export type PatchContactRequestZodType = z.infer<typeof zPatchContactRequest>;

/**
 * Up to 250 contacts to create or update in the contact directory, each as its attribute values **keyed by attribute key** (`ContactAttributeKeyResource.key`), as in `CreateContactRequest`. More than 250 rows answers **422** `limit_exceeded` on `contacts`.
 *
 * Every row needs a non-empty value for the directory's matching key (`matchingKey`: `email` or `userId`); `email` must be a valid email. A row matches the existing contacts with its matching key's value: the one that also has the row's `userId` is updated, otherwise the oldest; the other matches are left alone. A row that matches no contact creates one. An update sets the keys the row names and leaves the contact's other values alone.
 *
 * `email` and `userId` are unique within the directory: two rows with the same value for either answer **422** `duplicate_identifier`, naming every row after the first, and nothing is written. A row that would take an `email` or `userId` another contact holds is reported `failed` and writes nothing; the other rows still apply.
 *
 * A key the directory doesn't have is created, named after the key, with a data type detected from the batch's values (a number, an ISO 8601 date, otherwise a string). A new key must be a safe identifier (a letter, then lowercase letters, numbers and underscores) and not one of the reserved default keys, and the directory can hold at most 150 keys; otherwise the request answers **422** and nothing is written. A value for an existing `number` or `date` key must parse as one (**422**, naming the row and key); a JSON number is sent as its text.
 *
 */
export const zBulkUpsertContactsRequest = z.strictObject({
  contacts: z
    .array(
      z.strictObject({
        attributes: zContactAttributesInput,
      })
    )
    .min(1)
    .max(250),
});

export type BulkUpsertContactsRequestZodType = z.infer<typeof zBulkUpsertContactsRequest>;

/**
 * What each row of a bulk upsert did, in request order, with the totals.
 */
export const zBulkUpsertContactsResult = z.strictObject({
  summary: z.strictObject({
    created: z.int().gte(0),
    updated: z.int().gte(0),
    failed: z.int().gte(0),
  }),
  rows: z.array(
    z.union([
      z.strictObject({
        index: z.int().gte(0),
        status: z.enum(["created", "updated"]),
        contactId: z.cuid2(),
      }),
      z.strictObject({
        index: z.int().gte(0),
        status: z.enum(["failed"]),
        error: z.strictObject({
          code: z.enum(["contact_attribute_value_taken"]),
          detail: z.string(),
          attribute: z.enum(["email", "userId"]),
        }),
      }),
    ])
  ),
});

export type BulkUpsertContactsResultZodType = z.infer<typeof zBulkUpsertContactsResult>;

/**
 * A contact attribute key of a contact directory, shared by every workspace linked to it. Use `key` as `targeting.filters[].resource.root.contactAttributeKey` on an app survey; `dataType` indicates which operators apply (e.g. `number`/`date` attributes support arithmetic/date operators).
 *
 */
export const zContactAttributeKeyResource = z.strictObject({
  id: z.cuid2(),
  key: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  type: z.enum(["default", "custom"]),
  dataType: z.enum(["string", "number", "date"]),
  isUnique: z.boolean(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export type ContactAttributeKeyResourceZodType = z.infer<typeof zContactAttributeKeyResource>;

/**
 * A new custom contact attribute key of the contact directory. Every workspace linked to the directory sees it. `key` is what contacts, imports and targeting filters name the attribute by, and can't be changed later; neither can `dataType`.
 *
 * A `key` the directory already has answers **409** `contact_attribute_key_taken`. The keys `user_id`, `first_name` and `last_name` are reserved for future default attributes and answer **422** naming `key`. A directory holds at most 150 attribute keys, default ones included: one more answers **422** `limit_exceeded`.
 *
 */
export const zCreateContactAttributeKeyRequest = z.strictObject({
  key: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-z][a-z0-9_]*$/),
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).nullish(),
  dataType: z.enum(["string", "number", "date"]).optional().default("string"),
});

export type CreateContactAttributeKeyRequestZodType = z.infer<typeof zCreateContactAttributeKeyRequest>;

/**
 * Changes a custom contact attribute key's display name or description; a field left out keeps its value, and a request that changes nothing answers the key as it is.
 *
 * `key` and `dataType` can't be changed: sending the current value is accepted and changes nothing, and another value answers **422** `read_only_field`. A default key (`type: default`, such as `email` or `userId`) can't be changed at all: a new `name` or `description` for one answers **422** `read_only_field`.
 *
 */
export const zPatchContactAttributeKeyRequest = z.strictObject({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).nullish(),
  key: z.string().max(255).optional(),
  dataType: z.enum(["string", "number", "date"]).optional(),
  expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

export type PatchContactAttributeKeyRequestZodType = z.infer<typeof zPatchContactAttributeKeyRequest>;

export const zKnowledgeGraphSummary = z.strictObject({
  id: z.cuid2(),
  name: z.string().min(1).max(200),
  revision: z.int().gte(1),
  updatedAt: z.iso.datetime({ offset: true }),
  isDefault: z.boolean(),
});

export type KnowledgeGraphSummaryZodType = z.infer<typeof zKnowledgeGraphSummary>;

/**
 * Versioned context content only, without graph identity or access grants. At most 2,000 items in total and 262,144 UTF-8 bytes after JSON serialization. Content IDs must be unique across sections and items. NUL characters and lone surrogate code units are rejected. Names are trimmed before measuring the canonical document byte limit.
 */
export const zKnowledgeGraphDocument = z.strictObject({
  schemaVersion: z.literal(1),
  sections: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(100),
        name: z.string().min(1).max(200),
        description: z.string().min(0).max(8000),
        items: z
          .array(
            z.strictObject({
              id: z.string().min(1).max(100),
              name: z.string().min(1).max(200),
              description: z.string().min(0).max(8000),
            })
          )
          .max(100),
      })
    )
    .max(100),
});

export type KnowledgeGraphDocumentZodType = z.infer<typeof zKnowledgeGraphDocument>;

export const zKnowledgeGraphCreateRequest = z.strictObject({
  name: z.string().min(1).max(200),
  document: zKnowledgeGraphDocument.optional(),
  idempotencyKey: z.uuid(),
});

export type KnowledgeGraphCreateRequestZodType = z.infer<typeof zKnowledgeGraphCreateRequest>;

/**
 * Stored version 1 context content. Reads and exports preserve existing content across changes to edit limits. New and replaced content is validated against KnowledgeGraphDocument.
 */
export const zKnowledgeGraphStoredDocument = z.strictObject({
  schemaVersion: z.literal(1),
  sections: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      items: z.array(
        z.strictObject({
          id: z.string(),
          name: z.string(),
          description: z.string(),
        })
      ),
    })
  ),
});

export type KnowledgeGraphStoredDocumentZodType = z.infer<typeof zKnowledgeGraphStoredDocument>;

export const zKnowledgeGraphResource = z.strictObject({
  id: z.cuid2(),
  name: z.string().min(1).max(200),
  revision: z.int().gte(1),
  updatedAt: z.iso.datetime({ offset: true }),
  isDefault: z.boolean(),
  document: zKnowledgeGraphStoredDocument,
});

export type KnowledgeGraphResourceZodType = z.infer<typeof zKnowledgeGraphResource>;

export const zKnowledgeGraphUpdateRequest = z.strictObject({
  expectedUpdatedAt: z.iso.datetime({ offset: true }),
  name: z.string().min(1).max(200).optional(),
  document: zKnowledgeGraphDocument.optional(),
});

export type KnowledgeGraphUpdateRequestZodType = z.infer<typeof zKnowledgeGraphUpdateRequest>;

export const zKnowledgeGraphAssignmentReference = z.strictObject({
  id: z.cuid2(),
  name: z.string(),
});

export type KnowledgeGraphAssignmentReferenceZodType = z.infer<typeof zKnowledgeGraphAssignmentReference>;

export const zKnowledgeGraphArchiveImpact = z.strictObject({
  workspaces: z.array(zKnowledgeGraphAssignmentReference).max(10000),
  datasets: z.array(zKnowledgeGraphAssignmentReference).max(10000),
  graphId: z.cuid2(),
  name: z.string(),
  isDefault: z.boolean(),
  workspaceIds: z.array(z.cuid2()).max(10000),
  datasetIds: z.array(z.cuid2()).max(10000),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export type KnowledgeGraphArchiveImpactZodType = z.infer<typeof zKnowledgeGraphArchiveImpact>;

export const zKnowledgeGraphArchiveRequest = z.strictObject({
  expectedImpactHash: z.string().regex(/^[a-f0-9]{64}$/),
  replacementKnowledgeGraphId: z.cuid2().optional(),
});

export type KnowledgeGraphArchiveRequestZodType = z.infer<typeof zKnowledgeGraphArchiveRequest>;

export const zKnowledgeGraphArchiveResult = z.strictObject({
  id: z.cuid2(),
  archivedAt: z.iso.datetime({ offset: true }),
});

export type KnowledgeGraphArchiveResultZodType = z.infer<typeof zKnowledgeGraphArchiveResult>;

export const zKnowledgeGraphGroupTarget = z.strictObject({
  type: z.enum(["workspace", "dataset"]),
  id: z.cuid2(),
});

export type KnowledgeGraphGroupTargetZodType = z.infer<typeof zKnowledgeGraphGroupTarget>;

export const zKnowledgeGraphGroupPreviewRequest = z.strictObject({
  target: zKnowledgeGraphGroupTarget,
});

export type KnowledgeGraphGroupPreviewRequestZodType = z.infer<typeof zKnowledgeGraphGroupPreviewRequest>;

export const zKnowledgeGraphGroup = z.strictObject({
  workspaces: z.array(zKnowledgeGraphAssignmentReference).max(10000),
  datasets: z.array(zKnowledgeGraphAssignmentReference).max(10000),
  workspaceIds: z.array(z.cuid2()).max(10000),
  datasetIds: z.array(z.cuid2()).max(10000),
  knowledgeGraphId: z.cuid2(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export type KnowledgeGraphGroupZodType = z.infer<typeof zKnowledgeGraphGroup>;

export const zKnowledgeGraphGroupReassignRequest = z.strictObject({
  target: zKnowledgeGraphGroupTarget,
  knowledgeGraphId: z.cuid2(),
  expectedGroupHash: z.string().regex(/^[a-f0-9]{64}$/),
});

export type KnowledgeGraphGroupReassignRequestZodType = z.infer<typeof zKnowledgeGraphGroupReassignRequest>;

/**
 * Survey identifier. A survey the caller can't see answers **403**, whether or not it exists.
 */
export const zSurveyIdPath = z.cuid2();

export type SurveyIdPathZodType = z.infer<typeof zSurveyIdPath>;

/**
 * Opaque cursor returned as `meta.nextCursor` from the previous page. Omit on the first request.
 */
export const zCursorQuery = z.string();

export type CursorQueryZodType = z.infer<typeof zCursorQuery>;

/**
 * Distribution identifier. A distribution of another survey, and an id that does not exist, answer **403** like a survey the caller can't see.
 */
export const zDistributionIdPath = z.cuid2();

export type DistributionIdPathZodType = z.infer<typeof zDistributionIdPath>;

/**
 * Only records created at or after this instant (**inclusive**). Mutually exclusive with `filter[createdAt][gt]` — sending both is a **400**.
 */
export const zCreatedAtGteQuery = z.iso.datetime({ offset: true });

export type CreatedAtGteQueryZodType = z.infer<typeof zCreatedAtGteQuery>;

/**
 * Only records created strictly after this instant (**exclusive**). Paired with `filter[createdAt][lt]` this is a fully open `(start, end)` window. For a half-open `[start, end)` window — the one whose consecutive pages tile without dropping a record that sits exactly on a boundary instant — use `filter[createdAt][gte]` with `filter[createdAt][lt]`. Mutually exclusive with `filter[createdAt][gte]` — sending both is a **400**.
 */
export const zCreatedAtGtQuery = z.iso.datetime({ offset: true });

export type CreatedAtGtQueryZodType = z.infer<typeof zCreatedAtGtQuery>;

/**
 * Only records created at or before this instant (**inclusive**). Mutually exclusive with `filter[createdAt][lt]` — sending both is a **400**.
 */
export const zCreatedAtLteQuery = z.iso.datetime({ offset: true });

export type CreatedAtLteQueryZodType = z.infer<typeof zCreatedAtLteQuery>;

/**
 * Only records created strictly before this instant (**exclusive**). The upper bound of a half-open `[start, end)` window, which is what makes consecutive windows tile without overlapping or dropping a record on the boundary. Mutually exclusive with `filter[createdAt][lte]` — sending both is a **400**.
 */
export const zCreatedAtLtQuery = z.iso.datetime({ offset: true });

export type CreatedAtLtQueryZodType = z.infer<typeof zCreatedAtLtQuery>;

/**
 * Survey invite identifier. An invite of another survey, and an id that does not exist, answer **403** like a survey the caller can't see.
 */
export const zSurveyInviteIdPath = z.cuid2();

export type SurveyInviteIdPathZodType = z.infer<typeof zSurveyInviteIdPath>;

/**
 * Workspace identifier. This is the canonical container ID for v3 APIs.
 */
export const zWorkspaceIdQuery = z.cuid2();

export type WorkspaceIdQueryZodType = z.infer<typeof zWorkspaceIdQuery>;

/**
 * Page size. A value above the maximum is rejected with **400** rather than silently reduced to it — v3 rejects unusable input instead of substituting its own, the same way it rejects unrecognized query parameters. The server may still return fewer items than requested, so treat `meta.nextCursor` as the only end-of-collection signal rather than comparing the page length against `limit`.
 */
export const zLimitQuery = z.int().gte(1).lte(250).default(20);

export type LimitQueryZodType = z.infer<typeof zLimitQuery>;

/**
 * Response identifier.
 */
export const zResponseIdPath = z.cuid2();

export type ResponseIdPathZodType = z.infer<typeof zResponseIdPath>;

/**
 * Creative identifier.
 */
export const zCreativeIdPath = z.cuid2();

export type CreativeIdPathZodType = z.infer<typeof zCreativeIdPath>;

/**
 * Workspace identifier.
 */
export const zWorkspaceIdPath = z.cuid2();

export type WorkspaceIdPathZodType = z.infer<typeof zWorkspaceIdPath>;

/**
 * Contact directory identifier.
 */
export const zContactDirectoryIdPath = z.cuid2();

export type ContactDirectoryIdPathZodType = z.infer<typeof zContactDirectoryIdPath>;

/**
 * What happens to the workspace's surveys that target the contact directory (in-progress or scheduled app surveys whose segment has filters). `pause` pauses them in the same write (a scheduled one also loses its publish date). `keep` leaves them as they are: they reach nobody until the workspace is linked to the directory again, and then work again unchanged (ADR 0063). Needed only while the workspace has such surveys; without it the request answers **409** listing them.
 */
export const zTargetedSurveysQuery = z.enum(["pause", "keep"]);

export type TargetedSurveysQueryZodType = z.infer<typeof zTargetedSurveysQuery>;

/**
 * Contact identifier.
 */
export const zContactIdPath = z.cuid2();

export type ContactIdPathZodType = z.infer<typeof zContactIdPath>;

/**
 * Contact attribute key identifier (`id` from the list).
 */
export const zContactAttributeKeyIdPath = z.cuid2();

export type ContactAttributeKeyIdPathZodType = z.infer<typeof zContactAttributeKeyIdPath>;

export const zGenerateTaxonomyV3Body = zGenerateTaxonomyRequest;

export type GenerateTaxonomyV3BodyZodType = z.infer<typeof zGenerateTaxonomyV3Body>;

export const zGetTaxonomyAutomationV3Query = z.object({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
});

export type GetTaxonomyAutomationV3QueryZodType = z.infer<typeof zGetTaxonomyAutomationV3Query>;

export const zUpdateTaxonomyAutomationV3Body = zUpdateTaxonomyAutomationRequest;

export type UpdateTaxonomyAutomationV3BodyZodType = z.infer<typeof zUpdateTaxonomyAutomationV3Body>;

export const zGetTaxonomyWeeklyAdditionsV3Query = z.object({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
  jobId: z.uuid().optional(),
  after: z.uuid().optional(),
  limit: z.int().gte(1).lte(100).optional(),
});

export type GetTaxonomyWeeklyAdditionsV3QueryZodType = z.infer<typeof zGetTaxonomyWeeklyAdditionsV3Query>;

export const zGetTaxonomyJobV3Path = z.object({
  jobId: z.uuid(),
});

export type GetTaxonomyJobV3PathZodType = z.infer<typeof zGetTaxonomyJobV3Path>;

export const zGetTaxonomyJobV3Query = z.object({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
});

export type GetTaxonomyJobV3QueryZodType = z.infer<typeof zGetTaxonomyJobV3Query>;

export const zResumeTaxonomyJobV3Body = zResumeTaxonomyRequest;

export type ResumeTaxonomyJobV3BodyZodType = z.infer<typeof zResumeTaxonomyJobV3Body>;

export const zResumeTaxonomyJobV3Path = z.object({
  jobId: z.uuid(),
});

export type ResumeTaxonomyJobV3PathZodType = z.infer<typeof zResumeTaxonomyJobV3Path>;

export const zRefreshTaxonomyV3Body = zRefreshTaxonomyRequest;

export type RefreshTaxonomyV3BodyZodType = z.infer<typeof zRefreshTaxonomyV3Body>;

export const zGetTaxonomyTopicsV3Query = z.object({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
});

export type GetTaxonomyTopicsV3QueryZodType = z.infer<typeof zGetTaxonomyTopicsV3Query>;

export const zCreateTaxonomyTopicV3Body = zCreateTaxonomyTopicRequest;

export type CreateTaxonomyTopicV3BodyZodType = z.infer<typeof zCreateTaxonomyTopicV3Body>;

export const zRemoveTaxonomyTopicV3Body = zRemoveTaxonomyTopicRequest;

export type RemoveTaxonomyTopicV3BodyZodType = z.infer<typeof zRemoveTaxonomyTopicV3Body>;

export const zRemoveTaxonomyTopicV3Path = z.object({
  topicId: z.uuid(),
});

export type RemoveTaxonomyTopicV3PathZodType = z.infer<typeof zRemoveTaxonomyTopicV3Path>;

export const zRenameTaxonomyTopicV3Body = zRenameTaxonomyTopicRequest;

export type RenameTaxonomyTopicV3BodyZodType = z.infer<typeof zRenameTaxonomyTopicV3Body>;

export const zRenameTaxonomyTopicV3Path = z.object({
  topicId: z.uuid(),
});

export type RenameTaxonomyTopicV3PathZodType = z.infer<typeof zRenameTaxonomyTopicV3Path>;

export const zMoveTaxonomyTopicV3Body = zMoveTaxonomyTopicRequest;

export type MoveTaxonomyTopicV3BodyZodType = z.infer<typeof zMoveTaxonomyTopicV3Body>;

export const zMoveTaxonomyTopicV3Path = z.object({
  topicId: z.uuid(),
});

export type MoveTaxonomyTopicV3PathZodType = z.infer<typeof zMoveTaxonomyTopicV3Path>;

export const zMergeTaxonomyTopicV3Body = zMergeTaxonomyTopicRequest;

export type MergeTaxonomyTopicV3BodyZodType = z.infer<typeof zMergeTaxonomyTopicV3Body>;

export const zMergeTaxonomyTopicV3Path = z.object({
  topicId: z.uuid(),
});

export type MergeTaxonomyTopicV3PathZodType = z.infer<typeof zMergeTaxonomyTopicV3Path>;

export const zGetFeedbackRecordTopicAssignmentsV3Path = z.object({
  recordId: z.uuid(),
});

export type GetFeedbackRecordTopicAssignmentsV3PathZodType = z.infer<
  typeof zGetFeedbackRecordTopicAssignmentsV3Path
>;

export const zGetFeedbackRecordTopicAssignmentsV3Query = z.object({
  workspaceId: z.cuid2(),
  datasetId: z.cuid2(),
});

export type GetFeedbackRecordTopicAssignmentsV3QueryZodType = z.infer<
  typeof zGetFeedbackRecordTopicAssignmentsV3Query
>;

export const zGetSurveyDistributionsV3Path = z.object({
  surveyId: z.cuid2(),
});

export type GetSurveyDistributionsV3PathZodType = z.infer<typeof zGetSurveyDistributionsV3Path>;

export const zGetSurveyDistributionsV3Query = z.object({
  limit: z.int().gte(1).lte(250).optional().default(50),
  cursor: z.string().optional(),
  "filter[status][in]": z.array(zDistributionStatus).optional(),
  "filter[type][in]": z.array(zDistributionType).optional(),
  sortBy: z.enum(["createdAt", "-createdAt"]).optional().default("createdAt"),
  includeTotalCount: z.boolean().optional().default(false),
});

export type GetSurveyDistributionsV3QueryZodType = z.infer<typeof zGetSurveyDistributionsV3Query>;

export const zCreateSurveyDistributionV3Body = zCreateDistributionRequest;

export type CreateSurveyDistributionV3BodyZodType = z.infer<typeof zCreateSurveyDistributionV3Body>;

export const zCreateSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
});

export type CreateSurveyDistributionV3PathZodType = z.infer<typeof zCreateSurveyDistributionV3Path>;

export const zDeleteSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type DeleteSurveyDistributionV3PathZodType = z.infer<typeof zDeleteSurveyDistributionV3Path>;

export const zGetSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type GetSurveyDistributionV3PathZodType = z.infer<typeof zGetSurveyDistributionV3Path>;

export const zUpdateSurveyDistributionV3Body = zPatchDistributionRequest;

export type UpdateSurveyDistributionV3BodyZodType = z.infer<typeof zUpdateSurveyDistributionV3Body>;

export const zUpdateSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type UpdateSurveyDistributionV3PathZodType = z.infer<typeof zUpdateSurveyDistributionV3Path>;

export const zPublishSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type PublishSurveyDistributionV3PathZodType = z.infer<typeof zPublishSurveyDistributionV3Path>;

export const zPauseSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type PauseSurveyDistributionV3PathZodType = z.infer<typeof zPauseSurveyDistributionV3Path>;

export const zResumeSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type ResumeSurveyDistributionV3PathZodType = z.infer<typeof zResumeSurveyDistributionV3Path>;

export const zArchiveSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type ArchiveSurveyDistributionV3PathZodType = z.infer<typeof zArchiveSurveyDistributionV3Path>;

export const zUnarchiveSurveyDistributionV3Path = z.object({
  surveyId: z.cuid2(),
  distributionId: z.cuid2(),
});

export type UnarchiveSurveyDistributionV3PathZodType = z.infer<typeof zUnarchiveSurveyDistributionV3Path>;

export const zGetSurveyInvitesV3Path = z.object({
  surveyId: z.cuid2(),
});

export type GetSurveyInvitesV3PathZodType = z.infer<typeof zGetSurveyInvitesV3Path>;

export const zGetSurveyInvitesV3Query = z.object({
  limit: z.int().gte(1).lte(250).optional().default(50),
  cursor: z.string().optional(),
  "filter[status][in]": z.array(zSurveyInviteStatus).optional(),
  "filter[externalReference][in]": z.array(z.string()).optional(),
  distributionId: z.cuid2().optional(),
  contactId: z.cuid2().optional(),
  workflowId: z.cuid2().optional(),
  "filter[createdAt][gte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][gt]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lt]": z.iso.datetime({ offset: true }).optional(),
  sortBy: z.enum(["-createdAt", "createdAt"]).optional().default("-createdAt"),
  includeTotalCount: z.boolean().optional().default(false),
});

export type GetSurveyInvitesV3QueryZodType = z.infer<typeof zGetSurveyInvitesV3Query>;

export const zCreateSurveyInvitesV3Body = zCreateSurveyInvitesRequest;

export type CreateSurveyInvitesV3BodyZodType = z.infer<typeof zCreateSurveyInvitesV3Body>;

export const zCreateSurveyInvitesV3Path = z.object({
  surveyId: z.cuid2(),
});

export type CreateSurveyInvitesV3PathZodType = z.infer<typeof zCreateSurveyInvitesV3Path>;

export const zDeleteSurveyInviteV3Path = z.object({
  surveyId: z.cuid2(),
  inviteId: z.cuid2(),
});

export type DeleteSurveyInviteV3PathZodType = z.infer<typeof zDeleteSurveyInviteV3Path>;

export const zGetSurveyInviteV3Path = z.object({
  surveyId: z.cuid2(),
  inviteId: z.cuid2(),
});

export type GetSurveyInviteV3PathZodType = z.infer<typeof zGetSurveyInviteV3Path>;

export const zUpdateSurveyInviteV3Body = zPatchSurveyInviteRequest;

export type UpdateSurveyInviteV3BodyZodType = z.infer<typeof zUpdateSurveyInviteV3Body>;

export const zUpdateSurveyInviteV3Path = z.object({
  surveyId: z.cuid2(),
  inviteId: z.cuid2(),
});

export type UpdateSurveyInviteV3PathZodType = z.infer<typeof zUpdateSurveyInviteV3Path>;

export const zRevokeSurveyInviteV3Path = z.object({
  surveyId: z.cuid2(),
  inviteId: z.cuid2(),
});

export type RevokeSurveyInviteV3PathZodType = z.infer<typeof zRevokeSurveyInviteV3Path>;

export const zGetSurveyPreviewLinkV3Path = z.object({
  surveyId: z.cuid2(),
});

export type GetSurveyPreviewLinkV3PathZodType = z.infer<typeof zGetSurveyPreviewLinkV3Path>;

export const zUpdateSurveyPreviewLinkV3Body = zUpdateSurveyPreviewLinkRequest;

export type UpdateSurveyPreviewLinkV3BodyZodType = z.infer<typeof zUpdateSurveyPreviewLinkV3Body>;

export const zUpdateSurveyPreviewLinkV3Path = z.object({
  surveyId: z.cuid2(),
});

export type UpdateSurveyPreviewLinkV3PathZodType = z.infer<typeof zUpdateSurveyPreviewLinkV3Path>;

export const zResetSurveyPreviewLinkV3Path = z.object({
  surveyId: z.cuid2(),
});

export type ResetSurveyPreviewLinkV3PathZodType = z.infer<typeof zResetSurveyPreviewLinkV3Path>;

export const zGetResponsesV3Query = z.object({
  workspaceId: z.cuid2(),
  limit: z.int().gte(1).lte(250).optional().default(20),
  cursor: z.string().optional(),
  surveyId: z.cuid2().optional(),
  contactId: z.cuid2().optional(),
  inviteId: z.cuid2().optional(),
  includeTotalCount: z.boolean().optional().default(false),
  "filter[createdAt][gte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][gt]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lt]": z.iso.datetime({ offset: true }).optional(),
  "filter[finished][eq]": z.boolean().optional(),
  "filter[language][in]": z.array(z.string()).optional(),
  "filter[id][in]": z.array(z.cuid2()).max(100).optional(),
  sortBy: z.enum(["-createdAt", "createdAt"]).optional().default("-createdAt"),
});

export type GetResponsesV3QueryZodType = z.infer<typeof zGetResponsesV3Query>;

export const zCreateResponseV3Body = zCreateResponseRequest;

export type CreateResponseV3BodyZodType = z.infer<typeof zCreateResponseV3Body>;

export const zCountResponsesV3Query = z.object({
  workspaceId: z.cuid2(),
  surveyId: z.cuid2().optional(),
  contactId: z.cuid2().optional(),
  inviteId: z.cuid2().optional(),
  "filter[createdAt][gte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][gt]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lt]": z.iso.datetime({ offset: true }).optional(),
  "filter[finished][eq]": z.boolean().optional(),
  "filter[language][in]": z.array(z.string()).optional(),
  "filter[id][in]": z.array(z.cuid2()).max(100).optional(),
  precision: z.enum(["capped", "exact"]).optional().default("capped"),
});

export type CountResponsesV3QueryZodType = z.infer<typeof zCountResponsesV3Query>;

export const zValidateResponseV3Body = zValidateResponseRequest;

export type ValidateResponseV3BodyZodType = z.infer<typeof zValidateResponseV3Body>;

export const zBatchDeleteResponsesV3Body = zBatchDeleteResponsesRequest;

export type BatchDeleteResponsesV3BodyZodType = z.infer<typeof zBatchDeleteResponsesV3Body>;

export const zBatchDeleteResponsesV3Query = z.object({
  workspaceId: z.cuid2(),
});

export type BatchDeleteResponsesV3QueryZodType = z.infer<typeof zBatchDeleteResponsesV3Query>;

export const zBatchSetResponsesOutcomeV3Body = zBatchSetResponsesOutcomeRequest;

export type BatchSetResponsesOutcomeV3BodyZodType = z.infer<typeof zBatchSetResponsesOutcomeV3Body>;

export const zBatchSetResponsesOutcomeV3Query = z.object({
  workspaceId: z.cuid2(),
});

export type BatchSetResponsesOutcomeV3QueryZodType = z.infer<typeof zBatchSetResponsesOutcomeV3Query>;

export const zDeleteResponseV3Path = z.object({
  responseId: z.cuid2(),
});

export type DeleteResponseV3PathZodType = z.infer<typeof zDeleteResponseV3Path>;

export const zGetResponseV3Path = z.object({
  responseId: z.cuid2(),
});

export type GetResponseV3PathZodType = z.infer<typeof zGetResponseV3Path>;

export const zUpdateResponseV3Body = zPatchResponseRequest;

export type UpdateResponseV3BodyZodType = z.infer<typeof zUpdateResponseV3Body>;

export const zUpdateResponseV3Path = z.object({
  responseId: z.cuid2(),
});

export type UpdateResponseV3PathZodType = z.infer<typeof zUpdateResponseV3Path>;

export const zGetCreativesV3Query = z.object({
  workspaceId: z.cuid2(),
  limit: z.int().gte(1).lte(250).optional().default(20),
  cursor: z.string().optional(),
  "filter[name][contains]": z.string().max(512).optional(),
  "filter[type][in]": z.array(zCreativeType).optional(),
  "filter[displayStatus][in]": z.array(zCreativeDisplayStatus).optional(),
  surveyId: z.cuid2().optional(),
  popupId: z.cuid2().optional(),
  sortBy: z.enum(["updatedAt", "createdAt", "name"]).optional().default("updatedAt"),
});

export type GetCreativesV3QueryZodType = z.infer<typeof zGetCreativesV3Query>;

export const zCreateCreativeV3Body = zCreateCreativeRequest;

export type CreateCreativeV3BodyZodType = z.infer<typeof zCreateCreativeV3Body>;

export const zPauseCreativesV3Body = zPauseCreativesRequest;

export type PauseCreativesV3BodyZodType = z.infer<typeof zPauseCreativesV3Body>;

export const zDeleteCreativeV3Path = z.object({
  creativeId: z.cuid2(),
});

export type DeleteCreativeV3PathZodType = z.infer<typeof zDeleteCreativeV3Path>;

export const zGetCreativeV3Path = z.object({
  creativeId: z.cuid2(),
});

export type GetCreativeV3PathZodType = z.infer<typeof zGetCreativeV3Path>;

export const zPatchCreativeV3Body = zPatchCreativeRequest;

export type PatchCreativeV3BodyZodType = z.infer<typeof zPatchCreativeV3Body>;

export const zPatchCreativeV3Path = z.object({
  creativeId: z.cuid2(),
});

export type PatchCreativeV3PathZodType = z.infer<typeof zPatchCreativeV3Path>;

export const zArchiveCreativeV3Path = z.object({
  creativeId: z.cuid2(),
});

export type ArchiveCreativeV3PathZodType = z.infer<typeof zArchiveCreativeV3Path>;

export const zRestoreCreativeV3Path = z.object({
  creativeId: z.cuid2(),
});

export type RestoreCreativeV3PathZodType = z.infer<typeof zRestoreCreativeV3Path>;

export const zDuplicateCreativeV3Path = z.object({
  creativeId: z.cuid2(),
});

export type DuplicateCreativeV3PathZodType = z.infer<typeof zDuplicateCreativeV3Path>;

export const zGetCreativeStatsV3Path = z.object({
  creativeId: z.cuid2(),
});

export type GetCreativeStatsV3PathZodType = z.infer<typeof zGetCreativeStatsV3Path>;

export const zGetCreativeStatsV3Query = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  groupBy: z.enum(["page", "device"]).optional(),
});

export type GetCreativeStatsV3QueryZodType = z.infer<typeof zGetCreativeStatsV3Query>;

export const zListContactDirectoriesV3Query = z.object({
  organizationId: z.cuid2(),
  limit: z.int().gte(1).lte(250).optional().default(50),
  cursor: z.string().optional(),
});

export type ListContactDirectoriesV3QueryZodType = z.infer<typeof zListContactDirectoriesV3Query>;

export const zCreateContactDirectoryV3Body = zCreateContactDirectoryRequest;

export type CreateContactDirectoryV3BodyZodType = z.infer<typeof zCreateContactDirectoryV3Body>;

export const zGetContactDirectoryV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type GetContactDirectoryV3PathZodType = z.infer<typeof zGetContactDirectoryV3Path>;

export const zPatchContactDirectoryV3Body = zPatchContactDirectoryRequest;

export type PatchContactDirectoryV3BodyZodType = z.infer<typeof zPatchContactDirectoryV3Body>;

export const zPatchContactDirectoryV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type PatchContactDirectoryV3PathZodType = z.infer<typeof zPatchContactDirectoryV3Path>;

export const zArchiveContactDirectoryV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type ArchiveContactDirectoryV3PathZodType = z.infer<typeof zArchiveContactDirectoryV3Path>;

export const zRestoreContactDirectoryV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type RestoreContactDirectoryV3PathZodType = z.infer<typeof zRestoreContactDirectoryV3Path>;

export const zUnlinkContactDirectoryWorkspaceV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  workspaceId: z.cuid2(),
});

export type UnlinkContactDirectoryWorkspaceV3PathZodType = z.infer<
  typeof zUnlinkContactDirectoryWorkspaceV3Path
>;

export const zUnlinkContactDirectoryWorkspaceV3Query = z.object({
  targetedSurveys: z.enum(["pause", "keep"]).optional(),
});

export type UnlinkContactDirectoryWorkspaceV3QueryZodType = z.infer<
  typeof zUnlinkContactDirectoryWorkspaceV3Query
>;

export const zLinkContactDirectoryWorkspaceV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  workspaceId: z.cuid2(),
});

export type LinkContactDirectoryWorkspaceV3PathZodType = z.infer<typeof zLinkContactDirectoryWorkspaceV3Path>;

export const zListContactDirectoryTargetedSurveysV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type ListContactDirectoryTargetedSurveysV3PathZodType = z.infer<
  typeof zListContactDirectoryTargetedSurveysV3Path
>;

export const zListContactsV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type ListContactsV3PathZodType = z.infer<typeof zListContactsV3Path>;

export const zListContactsV3Query = z.object({
  limit: z.int().gte(1).lte(250).optional().default(50),
  cursor: z.string().optional(),
  includeTotalCount: z.boolean().optional().default(false),
  search: z.string().max(512).optional(),
  sortBy: z.enum(["-createdAt", "createdAt"]).optional().default("-createdAt"),
  "filter[createdAt][gte]": z.iso.datetime({ offset: true }).optional(),
  "filter[createdAt][lte]": z.iso.datetime({ offset: true }).optional(),
});

export type ListContactsV3QueryZodType = z.infer<typeof zListContactsV3Query>;

export const zCreateContactV3Body = zCreateContactRequest;

export type CreateContactV3BodyZodType = z.infer<typeof zCreateContactV3Body>;

export const zCreateContactV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type CreateContactV3PathZodType = z.infer<typeof zCreateContactV3Path>;

export const zDeleteContactV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  contactId: z.cuid2(),
});

export type DeleteContactV3PathZodType = z.infer<typeof zDeleteContactV3Path>;

export const zGetContactV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  contactId: z.cuid2(),
});

export type GetContactV3PathZodType = z.infer<typeof zGetContactV3Path>;

export const zPatchContactV3Body = zPatchContactRequest;

export type PatchContactV3BodyZodType = z.infer<typeof zPatchContactV3Body>;

export const zPatchContactV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  contactId: z.cuid2(),
});

export type PatchContactV3PathZodType = z.infer<typeof zPatchContactV3Path>;

export const zBulkUpsertContactsV3Body = zBulkUpsertContactsRequest;

export type BulkUpsertContactsV3BodyZodType = z.infer<typeof zBulkUpsertContactsV3Body>;

export const zBulkUpsertContactsV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type BulkUpsertContactsV3PathZodType = z.infer<typeof zBulkUpsertContactsV3Path>;

export const zListContactAttributeValuesV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type ListContactAttributeValuesV3PathZodType = z.infer<typeof zListContactAttributeValuesV3Path>;

export const zListContactAttributeValuesV3Query = z.object({
  key: z.string().min(1).max(255),
  "filter[value][contains]": z.string().max(512).optional(),
  limit: z.int().gte(1).lte(100).optional().default(50),
});

export type ListContactAttributeValuesV3QueryZodType = z.infer<typeof zListContactAttributeValuesV3Query>;

export const zListContactAttributeKeysV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type ListContactAttributeKeysV3PathZodType = z.infer<typeof zListContactAttributeKeysV3Path>;

export const zListContactAttributeKeysV3Query = z.object({
  limit: z.int().gte(1).lte(250).optional().default(50),
  cursor: z.string().optional(),
  includeTotalCount: z.boolean().optional().default(false),
  search: z.string().max(512).optional(),
  "filter[dataType][in]": z.array(z.enum(["string", "number", "date"])).optional(),
  "filter[type][in]": z.array(z.enum(["default", "custom"])).optional(),
  sortBy: z.enum(["createdAt", "-createdAt", "name", "updatedAt", "-updatedAt"]).optional(),
});

export type ListContactAttributeKeysV3QueryZodType = z.infer<typeof zListContactAttributeKeysV3Query>;

export const zCreateContactAttributeKeyV3Body = zCreateContactAttributeKeyRequest;

export type CreateContactAttributeKeyV3BodyZodType = z.infer<typeof zCreateContactAttributeKeyV3Body>;

export const zCreateContactAttributeKeyV3Path = z.object({
  contactDirectoryId: z.cuid2(),
});

export type CreateContactAttributeKeyV3PathZodType = z.infer<typeof zCreateContactAttributeKeyV3Path>;

export const zDeleteContactAttributeKeyV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  contactAttributeKeyId: z.cuid2(),
});

export type DeleteContactAttributeKeyV3PathZodType = z.infer<typeof zDeleteContactAttributeKeyV3Path>;

export const zGetContactAttributeKeyV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  contactAttributeKeyId: z.cuid2(),
});

export type GetContactAttributeKeyV3PathZodType = z.infer<typeof zGetContactAttributeKeyV3Path>;

export const zPatchContactAttributeKeyV3Body = zPatchContactAttributeKeyRequest;

export type PatchContactAttributeKeyV3BodyZodType = z.infer<typeof zPatchContactAttributeKeyV3Body>;

export const zPatchContactAttributeKeyV3Path = z.object({
  contactDirectoryId: z.cuid2(),
  contactAttributeKeyId: z.cuid2(),
});

export type PatchContactAttributeKeyV3PathZodType = z.infer<typeof zPatchContactAttributeKeyV3Path>;

export const zListKnowledgeGraphsV3Query = z.object({
  organizationId: z.cuid2(),
});

export type ListKnowledgeGraphsV3QueryZodType = z.infer<typeof zListKnowledgeGraphsV3Query>;

export const zCreateKnowledgeGraphV3Body = zKnowledgeGraphCreateRequest;

export type CreateKnowledgeGraphV3BodyZodType = z.infer<typeof zCreateKnowledgeGraphV3Body>;

export const zCreateKnowledgeGraphV3Query = z.object({
  organizationId: z.cuid2(),
});

export type CreateKnowledgeGraphV3QueryZodType = z.infer<typeof zCreateKnowledgeGraphV3Query>;

export const zGetKnowledgeGraphV3Path = z.object({
  knowledgeGraphId: z.cuid2(),
});

export type GetKnowledgeGraphV3PathZodType = z.infer<typeof zGetKnowledgeGraphV3Path>;

export const zUpdateKnowledgeGraphV3Body = zKnowledgeGraphUpdateRequest;

export type UpdateKnowledgeGraphV3BodyZodType = z.infer<typeof zUpdateKnowledgeGraphV3Body>;

export const zUpdateKnowledgeGraphV3Path = z.object({
  knowledgeGraphId: z.cuid2(),
});

export type UpdateKnowledgeGraphV3PathZodType = z.infer<typeof zUpdateKnowledgeGraphV3Path>;

export const zGetKnowledgeGraphArchiveImpactV3Path = z.object({
  knowledgeGraphId: z.cuid2(),
});

export type GetKnowledgeGraphArchiveImpactV3PathZodType = z.infer<
  typeof zGetKnowledgeGraphArchiveImpactV3Path
>;

export const zArchiveKnowledgeGraphV3Body = zKnowledgeGraphArchiveRequest;

export type ArchiveKnowledgeGraphV3BodyZodType = z.infer<typeof zArchiveKnowledgeGraphV3Body>;

export const zArchiveKnowledgeGraphV3Path = z.object({
  knowledgeGraphId: z.cuid2(),
});

export type ArchiveKnowledgeGraphV3PathZodType = z.infer<typeof zArchiveKnowledgeGraphV3Path>;

export const zPreviewKnowledgeGraphAssignmentGroupV3Body = zKnowledgeGraphGroupPreviewRequest;

export type PreviewKnowledgeGraphAssignmentGroupV3BodyZodType = z.infer<
  typeof zPreviewKnowledgeGraphAssignmentGroupV3Body
>;

export const zPreviewKnowledgeGraphAssignmentGroupV3Query = z.object({
  organizationId: z.cuid2(),
});

export type PreviewKnowledgeGraphAssignmentGroupV3QueryZodType = z.infer<
  typeof zPreviewKnowledgeGraphAssignmentGroupV3Query
>;

export const zReassignKnowledgeGraphAssignmentGroupV3Body = zKnowledgeGraphGroupReassignRequest;

export type ReassignKnowledgeGraphAssignmentGroupV3BodyZodType = z.infer<
  typeof zReassignKnowledgeGraphAssignmentGroupV3Body
>;

export const zReassignKnowledgeGraphAssignmentGroupV3Query = z.object({
  organizationId: z.cuid2(),
});

export type ReassignKnowledgeGraphAssignmentGroupV3QueryZodType = z.infer<
  typeof zReassignKnowledgeGraphAssignmentGroupV3Query
>;
