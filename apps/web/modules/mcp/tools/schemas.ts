import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { ZCustomCssScope } from "@formbricks/types/custom-css";
import {
  ZSurveyFilters,
  ZSurveyStatus,
  ZSurveyType,
  ZSurveyVisibility,
} from "@formbricks/types/surveys/types";
import {
  MAX_FEEDBACK_RECORDS_PER_BATCH,
  ZV3FeedbackRecordCreateBodyFields,
  ZV3FeedbackRecordCreateBodyStrict,
  ZV3FeedbackRecordFilters,
  ZV3FeedbackRecordListFilters,
  ZV3FeedbackRecordSearchFilters,
  ZV3FeedbackRecordSimilarityFilters,
  ZV3FeedbackRecordUpdateBodyFields,
} from "@/app/api/v3/feedbackRecords/lib/schemas";
import type { TV3FeedbackRecord } from "@/app/api/v3/feedbackRecords/lib/serializers";
import { lengthBoundedArray } from "@/app/api/v3/lib/bounded-array";
import { ZV3SurveyEmbeddedField } from "@/app/api/v3/surveys/embedded-fields";
import { ZV3SurveyGenerateBody } from "@/app/api/v3/surveys/generate/schemas";
import {
  V3_BLOCK_REF_MAX_LENGTH,
  V3_SURVEY_MAX_BLOCKS,
  V3_SURVEY_MAX_EMBEDDED_FIELDS,
  V3_SURVEY_MAX_ENDINGS,
  V3_SURVEY_MAX_LANGUAGES,
  V3_SURVEY_MAX_START_LOGIC_RULES,
  V3_SURVEY_MAX_VARIABLES,
  ZV3EditSurveyBlocksBody,
  ZV3ExpectedUpdatedAt,
  ZV3SetSurveyBlockOrderBody,
  ZV3SurveyCustomCss,
} from "@/app/api/v3/surveys/schemas";
import {
  V3_COLLABORATOR_CANDIDATES_DEFAULT_LIMIT,
  V3_COLLABORATOR_CANDIDATES_MAX_LIMIT,
  ZV3SurveyCollaboratorPermission,
  ZV3SurveyCollaboratorType,
} from "@/app/api/v3/surveys/visibility/schemas";
import { ZV3WorkspaceCustomCssPatchBody } from "@/app/api/v3/workspaces/lib/custom-css-schemas";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";
import { MCP_MAX_CURSOR_LENGTH } from "./audience-schemas";
import { confirmArgument, confirmArgumentFor } from "./confirm-argument";
import {
  START_LOGIC_DESCRIPTION,
  SURVEY_BLOCKS_DESCRIPTION,
  SURVEY_EMBEDDED_FIELDS_DESCRIPTION,
} from "./survey-document-description";

/**
 * Every array argument is declared through `lengthBoundedArray`, never a bare `z.array().max()`: the
 * SDK validates arguments with Zod's `~standard.validate`, which parses every element before an
 * array-level `.max()` runs and collects one issue per element — ahead of the scope gate, so a
 * read-only token can trigger it (ENG-3384). The route-level array budget in `app/api/mcp/route.ts` is
 * the backstop; these bounds are the ones the tool schemas advertise to the model as `maxItems`.
 */
const MCP_MAX_FILTER_VALUES = 10;
const MCP_MAX_LANGUAGE_CODES = 20;

/**
 * Every schema here is `.strict()`, so an argument a tool does not declare is a loud error instead of a
 * silently discarded one (ENG-2256).
 *
 * This has teeth only since the SDK v2 migration. v1 was handed a raw `.shape` and rebuilt it via
 * `objectFromShape()`, which dropped any unknown-keys policy — so `.strict()` here would have been
 * decorative and a misspelled argument was stripped before our code ran. On a *filter* that failed in
 * the dangerous direction: `count_feedback_records` with the pre-#8650 spelling `userId` returned the
 * count for every record in the dataset rather than that user's, and reported success, so the agent had
 * no signal it had been handed the wrong number. v2 validates the schema instance itself, so strictness
 * is now enforced where it is declared.
 *
 * The cost, accepted deliberately: `additionalProperties: false` is advertised on every tool, so a
 * client that adds its own keys to `arguments` is rejected rather than tolerated.
 *
 * **Structured sub-objects are strict too, not just the outer one.** `.strict()` binds a single object,
 * so `filter` and its `name`/`status`/`type` children each need it as well — otherwise the same bug
 * reopens one level down, and worse, quietly: a misspelled `filter.status.include` is dropped, leaves
 * `filter.status` as `{}`, and the query runs unfiltered while reporting success. Raised in review on
 * #8859 after the first version of this change only did the outer objects.
 *
 * What still accepts an arbitrary nested shape, deliberately: the free-form `z.record` fields (`blocks`,
 * `metadata`, `welcomeCard`, and the `data` payloads), which the v3 survey document contract validates
 * once the call reaches the operation.
 *
 * The workflow `definition` on the two workflow tools is strict too, through an MCP-only strict variant
 * of the shared `packages/workflows` contract (ENG-2437); only its builder `ui` metadata stays open.
 * `./schemas.test.ts` holds the line: every structured object in every MCP tool schema, at any depth,
 * must be strict or the suite fails.
 *
 * Adding a schema? Add `.strict()` with it — and to every structured object nested inside it. Prefer
 * `z.strictObject({...})` for the nested ones: `.strict()` returns a clone that drops `.describe()`, so
 * appending it after a `.describe()` silently deletes the description the model reads.
 *
 * Array *elements* count as nested objects too — see `ZMcpCreateFeedbackRecordsInput.records`, where the
 * strictness has to come from the element schema rather than the array.
 *
 * And do not turn on @posthog/mcp's `context` injection (`lib/posthog/mcp-tracing.ts` keeps it off): it
 * injects a `context` argument into every tool's advertised schema, which these schemas would reject.
 */

export const ZMcpListSurveysInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID whose surveys should be listed."),
    // Deliberately capped below the HTTP API's 250: for an agent client the binding constraint is
    // context window, not server cost, so a larger page is a cost rather than a convenience.
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .describe("Maximum number of surveys to return. Defaults to 20.")
      .default(20),
    cursor: z
      .string()
      .min(1)
      .optional()
      .describe("Opaque pagination cursor from a previous list_surveys response."),
    includeTotalCount: z
      .boolean()
      .describe(
        "Whether to include the total matching survey count in the response metadata. Defaults to true."
      )
      .default(true),
    filter: z
      .object({
        name: z
          .strictObject({
            contains: z.string().max(512).optional().describe("Case-insensitive survey name substring."),
          })
          .describe("Filter by survey name.")
          .optional(),
        status: z
          .strictObject({
            in: lengthBoundedArray(z.union([ZSurveyStatus, z.literal("archived")]), {
              max: MCP_MAX_FILTER_VALUES,
              description:
                "Survey statuses to include, for example draft or inProgress. Add `archived` to include archived surveys, which are otherwise left out.",
            }).optional(),
          })
          .describe("Filter by survey status.")
          .optional(),
        type: z
          .strictObject({
            in: lengthBoundedArray(ZSurveyType, {
              max: MCP_MAX_FILTER_VALUES,
              description: "Survey types to include, for example link.",
            }).optional(),
          })
          .describe("Filter by survey type.")
          .optional(),
      })
      .strict()
      .describe("Optional supported v3 survey filters.")
      .optional(),
    sortBy: ZSurveyFilters.shape.sortBy
      .optional()
      .describe("Sort field for pagination. Defaults to the v3 API default of updatedAt."),
  })
  .strict();

export const ZMcpGetSurveyInput = z
  .object({
    surveyId: z.cuid2().describe("Survey ID to fetch."),
    lang: lengthBoundedArray(z.string().trim().min(1), {
      max: MCP_MAX_LANGUAGE_CODES,
      description: "Optional language codes or configured aliases used to filter translatable survey fields.",
    }).optional(),
    // Bounded per id too: unknown ids are echoed back in `blockFilter.missing`.
    blockIds: lengthBoundedArray(z.string().trim().min(1).max(V3_BLOCK_REF_MAX_LENGTH), {
      max: V3_SURVEY_MAX_BLOCKS,
      description:
        "Optional block ids: return only these blocks, in survey order. `blockFilter` (next to `data`) gives the survey's `blockCount` and any `missing` ids. A filtered survey is not whole: change its blocks with edit_survey_blocks, never by sending them back as patch_survey's `blocks`, which would delete the rest.",
    }).optional(),
    response_format: z
      .enum(["full", "outline"])
      .default("full")
      .describe(
        "full (default) returns the v3 survey resource. outline returns only its structure: id, name, type, status, updatedAt, defaultLanguage, each block's id, name, show-if condition count, logic rule and condition counts and elements (id, type, code, headline cut to 80 characters, required, option counts, optionsCopiedFrom, show-if condition and validation rule counts), the endings' ids and types and the start rule count."
      ),
  })
  .strict();

const ZMcpSurveyLanguageInput = z.strictObject({
  code: z.string().trim().min(1).describe("Language code or configured language alias."),
  default: z.boolean().optional().describe("Whether this language is the default language."),
  enabled: z.boolean().optional().describe("Whether this language is enabled."),
});

const ZMcpObjectInput = z.record(z.string(), z.unknown());

/**
 * `confirm` on every tool that changes survey content (ENG-6930). A survey that is not a draft and has
 * responses is left untouched without it, and the call answers 428 with the editor's caution text — so
 * the agent asks the user, then retries.
 */
const ZMcpSurveyWriteConfirm = z
  .boolean()
  .optional()
  .describe(
    "Set true only after the user agreed. Required to change a survey that is not a draft and already has responses; without it nothing changes and the call returns the caution to show the user."
  );

/**
 * `response_format` on the write tools that would otherwise return a whole resource (ENG-3069 block
 * editing, ENG-7508 create and patch, ENG-7508 feedback batches).
 *
 * It defaults to `concise` here but not on REST. A 31-block survey serializes to ~15k tokens, and
 * returning that from every write would refill the agent's context as fast as the old whole-array
 * patch did — the concise payload carries `updatedAt`, which is precisely the `expectedUpdatedAt` the
 * next call needs, so edits chain without re-reading. The factory keeps the enum and default in one
 * place while each tool names the payloads it actually returns.
 */
function responseFormat(concisePayload: string, detailedPayload: string) {
  return z
    .enum(["concise", "detailed"])
    .default("concise")
    .describe(`concise (default) returns ${concisePayload}. detailed returns ${detailedPayload}.`);
}

/** `response_format` on `create_survey` and `patch_survey`, which acknowledge a write the same way. */
const ZMcpSurveyWriteResponseFormat = responseFormat(
  "id, updatedAt (the next call's expectedUpdatedAt), blockCount, visibility and any warnings",
  "the full survey resource"
).optional();

export const ZMcpCreateSurveyInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID where the survey should be created."),
    name: z.string().trim().min(1).describe("Survey name."),
    type: z.literal("link").optional().describe("Survey type. Only link surveys are supported."),
    status: ZSurveyStatus.optional().describe("Initial survey status. Defaults to draft."),
    visibility: ZSurveyVisibility.optional().describe(
      "Initial visibility, set only when the survey is created (patch_survey does not take it). Omitted: a survey created by a signed-in user follows the organization's setting (restricted when survey visibility is enabled, otherwise workspace); one created with an API key is workspace-visible. `workspace` is readable by everyone with workspace access. `restricted` is readable by the owner, the collaborators added later with set_survey_visibility and the organization's owners and managers only; it needs a signed-in user and survey visibility enabled, else the call is refused with 403 visibility_not_enabled (feature off) or 422 visibility_change_not_allowed (an API key owns nothing). Change it later with set_survey_visibility, not patch_survey."
    ),
    defaultLanguage: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Default language code or configured language alias. Defaults to en-US."),
    metadata: ZMcpObjectInput.optional().describe("Survey metadata using the v3 survey document contract."),
    languages: lengthBoundedArray(ZMcpSurveyLanguageInput, {
      max: V3_SURVEY_MAX_LANGUAGES,
      description: "Configured survey languages using the v3 survey document contract.",
    }).optional(),
    showLanguageSwitch: z
      .boolean()
      .nullable()
      .optional()
      .describe("Show respondents a language switch on multi-language surveys. null or omitted means off."),
    autoSelectLanguage: z
      .boolean()
      .nullable()
      .optional()
      .describe(
        "Open the survey in the respondent's browser language when it matches an enabled survey language. null or omitted means off."
      ),
    welcomeCard: ZMcpObjectInput.optional().describe("Welcome card using the v3 survey document contract."),
    blocks: lengthBoundedArray(ZMcpObjectInput, {
      min: 1,
      max: V3_SURVEY_MAX_BLOCKS,
      description: SURVEY_BLOCKS_DESCRIPTION,
    }),
    endings: lengthBoundedArray(ZMcpObjectInput, {
      max: V3_SURVEY_MAX_ENDINGS,
      description: "Survey endings using the v3 survey document contract.",
    }).optional(),
    hiddenFields: ZMcpObjectInput.optional().describe("Hidden fields using the v3 survey document contract."),
    variables: lengthBoundedArray(ZMcpObjectInput, {
      max: V3_SURVEY_MAX_VARIABLES,
      description: "Survey variables using the v3 survey document contract.",
    }).optional(),
    startLogic: lengthBoundedArray(ZMcpObjectInput, {
      max: V3_SURVEY_MAX_START_LOGIC_RULES,
      description: START_LOGIC_DESCRIPTION,
    }).optional(),
    // The v3 entry schema itself (strict), so the advertised shape is the accepted one.
    embeddedFields: lengthBoundedArray(ZV3SurveyEmbeddedField, {
      max: V3_SURVEY_MAX_EMBEDDED_FIELDS,
      description: SURVEY_EMBEDDED_FIELDS_DESCRIPTION,
    }).optional(),
    customCss: ZV3SurveyCustomCss.optional(),
    response_format: ZMcpSurveyWriteResponseFormat,
  })
  .strict();

export const ZMcpPatchSurveyInput = z
  .object({
    surveyId: z.cuid2().describe("Survey ID to update."),
    data: z
      .record(z.string(), z.unknown())
      .describe(
        `Strict top-level v3 survey patch payload. Omitted top-level fields are preserved; provided objects and arrays replace that whole subtree. \`customCss\` is \`{ light, dark }\` source (both keys) or null to clear; omit it to keep the current CSS. \`startLogic\` replaces every rule before the first question; null or [] removes them. \`unlockedOptionTexts\` lists the option texts of a published survey the user agreed to change ({ elementId, list, optionId, language }); ask them first, since a changed option keeps its earlier answers. \`embeddedFields\`: ${SURVEY_EMBEDDED_FIELDS_DESCRIPTION} ${SURVEY_BLOCKS_DESCRIPTION} ${START_LOGIC_DESCRIPTION}`
      ),
    confirm: ZMcpSurveyWriteConfirm,
    response_format: ZMcpSurveyWriteResponseFormat,
  })
  .strict();

/**
 * ENG-7746: target an app survey at a saved segment, a thin adapter over the v3 survey PATCH with
 * `targeting.segmentId`. Takes no workspace or directory: the operation resolves both from the survey.
 */
export const ZMcpSetSurveySegmentInput = z
  .object({
    surveyId: z.cuid2().describe("The app survey to target."),
    segmentId: z
      .cuid2()
      .describe(
        "A saved segment of the contact directory the survey's workspace uses (list_segments with the contactDirectoryId from list_workspaces)."
      ),
    expectedUpdatedAt: ZV3ExpectedUpdatedAt.optional(),
    confirm: ZMcpSurveyWriteConfirm,
  })
  .strict();

/**
 * Block-level editing (ENG-3069). The bodies are the v3 REST schemas plus `surveyId`, so the two
 * surfaces cannot drift: one Zod definition, one set of messages.
 */
export const ZMcpEditSurveyBlocksInput = ZV3EditSurveyBlocksBody.extend({
  surveyId: z.cuid2().describe("Survey ID whose blocks should be edited."),
  response_format: responseFormat(
    "id, updatedAt, blockCount and the ops applied",
    "the full survey resource"
  ).optional(),
  confirm: ZMcpSurveyWriteConfirm,
}).strict();

export const ZMcpSetSurveyBlockOrderInput = ZV3SetSurveyBlockOrderBody.extend({
  surveyId: z.cuid2().describe("Survey ID whose block order should be set."),
  response_format: responseFormat(
    "id, updatedAt, blockCount and the order",
    "the full survey resource"
  ).optional(),
  confirm: ZMcpSurveyWriteConfirm,
}).strict();

export const ZMcpValidateSurveyInput = z
  .object({
    operation: z
      .enum(["create", "patch", "customCss"])
      .describe(
        "Validation operation to run. `customCss` processes custom CSS only and returns the compiled result and warnings."
      ),
    surveyId: z
      .cuid2()
      .optional()
      .describe(
        "Survey ID to validate against. Required for patch validation; optional for customCss with scope survey (must belong to workspaceId)."
      ),
    workspaceId: ZId.optional().describe(
      "Workspace ID. Required for, and only accepted by, customCss validation."
    ),
    scope: ZCustomCssScope.optional().describe(
      "customCss validation only: `workspace` (shared survey CSS) or `survey` (one survey's CSS)."
    ),
    data: ZMcpObjectInput.describe(
      `Create or patch payload to validate, or \`{ customCss: { light, dark } | null }\` for customCss. \`embeddedFields\`: ${SURVEY_EMBEDDED_FIELDS_DESCRIPTION} ${SURVEY_BLOCKS_DESCRIPTION} ${START_LOGIC_DESCRIPTION}`
    ),
  })
  .strict();

/**
 * The v3 generate body, extended only to describe each field: the prompt bounds and the language rules
 * are the route's own.
 */
export const ZMcpGenerateSurveyInput = ZV3SurveyGenerateBody.extend({
  workspaceId: ZV3SurveyGenerateBody.shape.workspaceId.describe("Workspace the draft is for."),
  prompt: ZV3SurveyGenerateBody.shape.prompt.describe(
    "What the survey should ask, in plain words (4 to 1200 characters). Say who it is for and what you want to learn."
  ),
  type: ZV3SurveyGenerateBody.shape.type.describe("`link` (default) or `app` (in-app widget)."),
  language: ZV3SurveyGenerateBody.shape.language.describe(
    "Preferred language code, used only when the prompt's own language is unclear."
  ),
  surveyLanguage: ZV3SurveyGenerateBody.shape.surveyLanguage.describe(
    "Required language code: the draft is written in it whatever language the prompt is in."
  ),
}).strict();

export const ZMcpGetWorkspaceCustomCssInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID whose shared survey CSS should be read."),
  })
  .strict();

export const ZMcpPatchWorkspaceCustomCssInput = ZV3WorkspaceCustomCssPatchBody.extend({
  workspaceId: ZId.describe("Workspace ID whose shared survey CSS should be saved or cleared."),
}).strict();

/**
 * The survey id alone: `restore_survey` and `get_survey_visibility`, and the base the archive and
 * visibility-change inputs extend. The visibility tools declare Surveys: Read / Write, but the operation
 * behind both is limited to whoever may manage visibility, so the scope cannot widen it.
 */
export const ZMcpSurveyIdInput = z
  .object({
    surveyId: z.cuid2().describe("Survey ID."),
  })
  .strict();

const ZMcpSurveyCollaboratorInput = z.strictObject({
  type: ZV3SurveyCollaboratorType.describe("`team`, or `user` for one person."),
  id: ZId.describe("Team or user ID from list_survey_collaborator_candidates."),
  permission: ZV3SurveyCollaboratorPermission.describe(
    "`read` views the survey and its responses; `write` also edits, archives and deletes it. The access the team or person has to the workspace caps it."
  ),
});

/**
 * Archive confirms first (it pauses a live survey and starts the purge clock), and so does sharing a survey
 * with the whole workspace or with collaborators, which exposes its responses: `confirm` counts only where
 * the client cannot show the prompt, as on the delete tools.
 */
export const ZMcpArchiveSurveyInput = ZMcpSurveyIdInput.extend({
  confirm: confirmArgumentFor("archiving this survey"),
}).strict();

export const ZMcpSetSurveyVisibilityInput = ZMcpSurveyIdInput.extend({
  visibility: ZSurveyVisibility.describe(
    "`workspace` shares the survey with the whole workspace and is confirmed first; `restricted` limits it to its owner, its collaborators and organization owners/managers, and is confirmed only when `collaborators` names someone."
  ),
  collaborators: lengthBoundedArray(ZMcpSurveyCollaboratorInput, {
    max: MAX_SURVEY_COLLABORATORS,
    description: `The complete list of teams and people the survey is shared with, at most ${MAX_SURVEY_COLLABORATORS}; a team counts as one. It replaces the stored list, so include everyone who should keep access; [] removes everyone. Omit it to leave the list as it is. Needs expectedVersion.`,
  }).optional(),
  expectedVersion: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "`version` from get_survey_visibility, required with `collaborators`. If the survey's visibility or collaborators changed since, nothing is saved and the call answers 409 survey_visibility_changed: read the state again."
    ),
  confirm: confirmArgumentFor("sharing this survey with the whole workspace or with these collaborators"),
}).strict();

export const ZMcpListSurveyCollaboratorCandidatesInput = ZMcpSurveyIdInput.extend({
  limit: z
    .number()
    .int()
    .min(1)
    .max(V3_COLLABORATOR_CANDIDATES_MAX_LIMIT)
    .default(V3_COLLABORATOR_CANDIDATES_DEFAULT_LIMIT)
    .describe(
      `Most teams and, separately, most people to return (1-${V3_COLLABORATOR_CANDIDATES_MAX_LIMIT}, default ${V3_COLLABORATOR_CANDIDATES_DEFAULT_LIMIT}). There is no next page: narrow the search when meta.truncated is true.`
    ),
  filter: z
    .strictObject({
      name: z
        .strictObject({
          contains: z
            .string()
            .max(255)
            .optional()
            .describe("Case-insensitive substring of a team's name, or of a person's name or email address."),
        })
        .optional()
        .describe("Filter by name."),
    })
    .optional()
    .describe("Optional filters."),
}).strict();

// list_workspaces takes only a page: it returns the workspaces the authenticated caller can access. Both
// fields are optional, so a zero-argument call (every client's first) keeps working. Strict, so a
// misspelled key is refused rather than ignored (ENG-2256). The default page is larger than the other
// lists': this is the discovery tool every workspace-scoped tool takes its `workspaceId` from, and each
// item is four short fields.
export const MCP_LIST_WORKSPACES_MAX_LIMIT = 100;
const MCP_LIST_WORKSPACES_DEFAULT_LIMIT = 50;

export const ZMcpListWorkspacesInput = z
  .object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(MCP_LIST_WORKSPACES_MAX_LIMIT)
      .default(MCP_LIST_WORKSPACES_DEFAULT_LIMIT)
      .describe(
        `Maximum number of workspaces to return. Defaults to ${String(MCP_LIST_WORKSPACES_DEFAULT_LIMIT)}.`
      ),
    cursor: z
      .string()
      .min(1)
      .max(MCP_MAX_CURSOR_LENGTH)
      .optional()
      .describe("Opaque pagination cursor (meta.nextCursor) from a previous list_workspaces response."),
  })
  .strict();

// Feedback records live in the Hub, addressed by a tenant that is always resolved server-side from the
// caller's workspace + feedback dataset. No schema here accepts a tenant_id; the Hub's `tenant_id` is
// surfaced outward as `dataset_id`.
const datasetIdField = ZId.optional().describe(
  "Feedback dataset to target. Optional when the workspace has exactly one active dataset; required when it has more than one. Use list_feedback_datasets to discover ids."
);

export const ZMcpListFeedbackDatasetsInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID whose feedback datasets should be listed."),
  })
  .strict();

/**
 * The record fields a `fields` projection may name, by the snake_case spelling a list response uses.
 *
 * The source of truth is the outward DTO's allowlist (`TV3FeedbackRecord` in
 * `app/api/v3/feedbackRecords/lib/serializers.ts`); the `satisfies` makes a renamed or removed field a
 * compile error here instead of a projection that silently returns nothing, and the check below makes a
 * new field one. `id` is absent because the projection always keeps it.
 */
const MCP_FEEDBACK_RECORD_PROJECTION_FIELDS = [
  "dataset_id",
  "submission_id",
  "source_type",
  "source_id",
  "source_name",
  "field_id",
  "field_type",
  "field_label",
  "field_group_id",
  "field_group_label",
  "user_id",
  "language",
  "value_text",
  "value_number",
  "value_boolean",
  "value_date",
  "value_id",
  "metadata",
  "sentiment",
  "sentiment_score",
  "emotions",
  "translation_lang_key",
  "value_text_translated",
  "collected_at",
  "created_at",
  "updated_at",
] as const satisfies readonly (keyof TV3FeedbackRecord)[];

/**
 * And the other direction: a field added to the DTO must be added above, or it can never be projected.
 * `never` when every outward field but `id` is listed; a missing one makes this assignment fail.
 */
const MCP_FEEDBACK_RECORD_FIELDS_UNLISTED: Exclude<
  keyof TV3FeedbackRecord,
  (typeof MCP_FEEDBACK_RECORD_PROJECTION_FIELDS)[number] | "id"
> extends never
  ? true
  : false = true;
void MCP_FEEDBACK_RECORD_FIELDS_UNLISTED;

export const ZMcpListFeedbackRecordsInput = ZV3FeedbackRecordListFilters.extend({
  workspaceId: ZId.describe("Workspace ID whose feedback records should be listed."),
  datasetId: datasetIdField,
  fields: lengthBoundedArray(z.enum(MCP_FEEDBACK_RECORD_PROJECTION_FIELDS), {
    min: 1,
    max: MCP_FEEDBACK_RECORD_PROJECTION_FIELDS.length,
  })
    .optional()
    .describe(
      'Project each returned record down to these fields, named as a record\'s own snake_case keys (the `data` shape of a list response), e.g. ["field_label", "value_text", "sentiment"]. `id` is always returned. Omit the argument for full records; an empty list is rejected.'
    ),
}).strict();

export const ZMcpGetFeedbackRecordInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID that owns the feedback record."),
    feedbackRecordId: z.uuid().describe("Feedback record ID (UUID) to fetch."),
    datasetId: datasetIdField,
  })
  .strict();

// Extends the plain field object rather than the refined body, so the value/field_type rule is enforced
// by the operations layer. (Before ENG-2256 that layer was also where a stripped unknown key surfaced,
// as a missing value; a misspelled key is now rejected by the SDK before the handler runs, so the
// operations layer only ever sees declared keys.)
export const ZMcpCreateFeedbackRecordInput = ZV3FeedbackRecordCreateBodyFields.extend({
  workspaceId: ZId.describe("Workspace ID to create the feedback record in."),
  datasetId: datasetIdField,
}).strict();

export const ZMcpCountFeedbackRecordsInput = ZV3FeedbackRecordFilters.extend({
  workspaceId: ZId.describe("Workspace ID whose feedback records should be counted."),
  datasetId: datasetIdField,
}).strict();

// The refined body is used here, unlike the single-record tool: an element schema is not extended with
// `workspaceId`/`datasetId` (those live on the outer object), so the refined form drops straight in and the
// value/field_type rule is enforced per element by the schema itself. The single-record tool could do the
// same — see the note there — it just doesn't need to.
export const ZMcpCreateFeedbackRecordsInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID to create the feedback records in."),
    datasetId: datasetIdField,
    // The strict variant: an unknown key *inside a record* must be rejected, not dropped. Without it
    // the outer `.strict()` below covers only the top level, so a misspelled `user_id` in a batch
    // import vanished silently — ENG-2256 in the one place it does the most damage.
    records: lengthBoundedArray(ZV3FeedbackRecordCreateBodyStrict, {
      min: 1,
      max: MAX_FEEDBACK_RECORDS_PER_BATCH,
      description: `Feedback records to create, 1–${MAX_FEEDBACK_RECORDS_PER_BATCH} per call. Every record is validated before any is written, so an invalid record fails the whole call rather than storing part of the batch.`,
    }),
    response_format: responseFormat(
      "each created record's id plus meta — the requested/created/failed counts and the failures by index",
      "the full created records"
    ).optional(),
  })
  .strict();

// The plain field object again (not the refined one), so the at-least-one-field rule is enforced by the
// operations layer. A choice, not a constraint: `refined.extend({...}).strict()` does work in Zod 4 —
// verified, including that the refinement survives both calls — so this could equally be enforced here.
// It is left in the operations layer because that is the one place both the MCP tools and the v3 REST
// routes pass through, so the rule exists once.
//
// `.strict()` here has a sharper edge than on the other tools, and deliberately so: the update set is a
// `.pick()` of eight mutable fields, so echoing back a record from `get_feedback_record` — the obvious
// read-modify-write loop — is now rejected rather than having its provenance quietly ignored. That is the
// ENG-2256 trade taken on purpose: a misspelled `value_text` would otherwise vanish and the "update" would
// silently change nothing. The rejection is recoverable (Zod's `unrecognized_keys` names every offending
// key) and the tool description tells the caller to strip them, so the loud version costs one retry where
// the quiet version cost a lost correction. Note this is the opposite call to the one made for the shared
// v3 REST body in `app/api/v3/feedbackRecords/lib/schemas.ts` — different clients: an agent re-reads the
// advertised schema and the error text on every call, a REST integration does not.
export const ZMcpUpdateFeedbackRecordInput = ZV3FeedbackRecordUpdateBodyFields.extend({
  workspaceId: ZId.describe("Workspace ID that owns the feedback record."),
  feedbackRecordId: z.uuid().describe("Feedback record ID (UUID) to update."),
  datasetId: datasetIdField,
}).strict();

export const ZMcpDeleteFeedbackRecordInput = z
  .object({
    workspaceId: ZId.describe("Workspace ID that owns the feedback record."),
    feedbackRecordId: z.uuid().describe("Feedback record ID (UUID) to delete permanently."),
    datasetId: datasetIdField,
    confirm: confirmArgument,
  })
  .strict();

export const ZMcpSearchFeedbackRecordsInput = ZV3FeedbackRecordSearchFilters.extend({
  workspaceId: ZId.describe("Workspace ID whose feedback records should be searched."),
  datasetId: datasetIdField,
}).strict();

export const ZMcpFindSimilarFeedbackRecordsInput = ZV3FeedbackRecordSimilarityFilters.extend({
  workspaceId: ZId.describe("Workspace ID that owns the feedback record."),
  feedbackRecordId: z.uuid().describe("Feedback record ID (UUID) to find similar records for."),
  datasetId: datasetIdField,
}).strict();

export type TMcpListSurveysInput = z.infer<typeof ZMcpListSurveysInput>;
export type TMcpListWorkspacesInput = z.infer<typeof ZMcpListWorkspacesInput>;
export type TMcpGetSurveyInput = z.infer<typeof ZMcpGetSurveyInput>;
export type TMcpCreateSurveyInput = z.infer<typeof ZMcpCreateSurveyInput>;
export type TMcpPatchSurveyInput = z.infer<typeof ZMcpPatchSurveyInput>;
export type TMcpSetSurveySegmentInput = z.infer<typeof ZMcpSetSurveySegmentInput>;
export type TMcpEditSurveyBlocksInput = z.infer<typeof ZMcpEditSurveyBlocksInput>;
export type TMcpSetSurveyBlockOrderInput = z.infer<typeof ZMcpSetSurveyBlockOrderInput>;
export type TMcpValidateSurveyInput = z.infer<typeof ZMcpValidateSurveyInput>;
export type TMcpGenerateSurveyInput = z.infer<typeof ZMcpGenerateSurveyInput>;
export type TMcpSurveyIdInput = z.infer<typeof ZMcpSurveyIdInput>;
export type TMcpArchiveSurveyInput = z.infer<typeof ZMcpArchiveSurveyInput>;
export type TMcpSetSurveyVisibilityInput = z.infer<typeof ZMcpSetSurveyVisibilityInput>;
export type TMcpListSurveyCollaboratorCandidatesInput = z.infer<
  typeof ZMcpListSurveyCollaboratorCandidatesInput
>;
export type TMcpGetWorkspaceCustomCssInput = z.infer<typeof ZMcpGetWorkspaceCustomCssInput>;
export type TMcpPatchWorkspaceCustomCssInput = z.infer<typeof ZMcpPatchWorkspaceCustomCssInput>;
export type TMcpListFeedbackDatasetsInput = z.infer<typeof ZMcpListFeedbackDatasetsInput>;
export type TMcpListFeedbackRecordsInput = z.infer<typeof ZMcpListFeedbackRecordsInput>;
export type TMcpGetFeedbackRecordInput = z.infer<typeof ZMcpGetFeedbackRecordInput>;
export type TMcpCreateFeedbackRecordInput = z.infer<typeof ZMcpCreateFeedbackRecordInput>;
export type TMcpCountFeedbackRecordsInput = z.infer<typeof ZMcpCountFeedbackRecordsInput>;
export type TMcpCreateFeedbackRecordsInput = z.infer<typeof ZMcpCreateFeedbackRecordsInput>;
export type TMcpUpdateFeedbackRecordInput = z.infer<typeof ZMcpUpdateFeedbackRecordInput>;
export type TMcpDeleteFeedbackRecordInput = z.infer<typeof ZMcpDeleteFeedbackRecordInput>;
export type TMcpSearchFeedbackRecordsInput = z.infer<typeof ZMcpSearchFeedbackRecordsInput>;
export type TMcpFindSimilarFeedbackRecordsInput = z.infer<typeof ZMcpFindSimilarFeedbackRecordsInput>;
