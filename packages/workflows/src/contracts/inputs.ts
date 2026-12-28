import { z } from "zod";
import { ZWorkflowStatus } from "../types/common";
import { ZWorkflowDefinitionInput, ZWorkflowDefinitionInputStrict } from "../types/document";
import { ZWorkflowRunStatus } from "../types/runs";
import { ZWorkflowTriggerType } from "../types/triggers/enum";
import { zPostgresText } from "./postgres-text";

/**
 * Route-agnostic operation inputs for the v3 Workflows API. HTTP concerns (the `filter[...]`
 * query family, the `Idempotency-Key` header, path params) are parsed by the transport layer
 * into these shapes; non-HTTP consumers can construct them directly.
 */

export const WORKFLOW_NAME_MAX_LENGTH = 120;
const ZWorkflowName = zPostgresText().max(WORKFLOW_NAME_MAX_LENGTH).trim().min(1);

// Create and patch are each built once and instantiated twice: with the lenient definition the v3
// REST route parses, and with the strict one MCP tools parse (ENG-2437), so the two can't drift.
const buildCreateWorkflowInput = (definition: typeof ZWorkflowDefinitionInput) =>
  z
    .strictObject({
      workspaceId: z.cuid2(),
      name: ZWorkflowName,
      description: z.string().max(500).nullable().optional(),
      status: z
        .literal("draft")
        .optional()
        .describe("Workflows are always created as drafts; only enable can make them live."),
      definition,
    })
    .describe("Creates a draft workflow.");

const buildPatchWorkflowFields = (definition: typeof ZWorkflowDefinitionInput) => ({
  name: ZWorkflowName.optional(),
  description: z.string().max(500).nullable().optional(),
  definition: definition
    .optional()
    .describe(
      "Only accepted while the workflow is draft or disabled; the live version of an enabled workflow is immutable. The definition GET returned, sent back unchanged, is not an edit and is accepted in any state."
    ),
});

const hasPatchField = (input: Record<string, unknown>): boolean =>
  input.name !== undefined || input.description !== undefined || input.definition !== undefined;

const AT_LEAST_ONE_FIELD = { message: "At least one field must be provided" };

const buildPatchWorkflowInput = (definition: typeof ZWorkflowDefinitionInput) =>
  z
    .strictObject(buildPatchWorkflowFields(definition))
    .refine(hasPatchField, AT_LEAST_ONE_FIELD)
    .describe("Partial workflow update. Status is never patchable; use the lifecycle operations.");

/**
 * The server-owned fields of the workflow resource, which a patch body may echo (ENG-3080) so a client
 * can fetch a workflow, change one field, and send it back. The handler splits them off before the
 * writable fields are parsed: a verified field must equal the value GET returned (otherwise a 422
 * `read_only_field`), an ignored one changes on its own and is dropped, and `updatedAt` becomes an
 * optimistic-concurrency precondition. Typed as `unknown` so a wrong value is reported per field as
 * `read_only_field`, not as a schema error.
 */
const readOnlyEcho = (description: string) => z.unknown().optional().describe(description);

export const WORKFLOW_PATCH_ECHO_FIELDS = {
  id: readOnlyEcho("Read-only echo. Must match the workflow being patched."),
  workspaceId: readOnlyEcho("Read-only echo. A workflow cannot be moved between workspaces."),
  status: readOnlyEcho(
    "Read-only echo. Change it with the enable, disable, archive and unarchive operations."
  ),
  triggerType: readOnlyEcho(
    "Read-only echo, derived from definition.trigger. Must match the stored value or the one the submitted definition derives."
  ),
  surveyId: readOnlyEcho(
    "Read-only echo, derived from definition.trigger. Must match the stored value or the one the submitted definition derives."
  ),
  createdBy: readOnlyEcho("Read-only echo of the creating user's id."),
  createdAt: readOnlyEcho("Read-only echo of the creation timestamp."),
  updatedAt: readOnlyEcho(
    "Read-only echo, and an optimistic-concurrency precondition: the write is applied only if the workflow has not changed since the read this value came from, and is otherwise a 409."
  ),
  creator: readOnlyEcho("Ignored: changes on its own."),
  lastRun: readOnlyEcho("Ignored: changes on its own."),
  runCount: readOnlyEcho("Ignored: changes on its own."),
  nextRunAt: readOnlyEcho("Ignored: changes on its own."),
} as const;

export type TWorkflowPatchEchoKey = keyof typeof WORKFLOW_PATCH_ECHO_FIELDS;
export const WORKFLOW_PATCH_ECHO_KEYS = Object.keys(WORKFLOW_PATCH_ECHO_FIELDS) as TWorkflowPatchEchoKey[];

const buildPatchWorkflowBody = (definition: typeof ZWorkflowDefinitionInput) =>
  z
    .strictObject({ ...buildPatchWorkflowFields(definition), ...WORKFLOW_PATCH_ECHO_FIELDS })
    .refine(hasPatchField, AT_LEAST_ONE_FIELD)
    .describe(
      "Partial workflow update. Accepts the workflow resource GET returns: its server-owned fields are verified, not written. Status is never patchable; use the lifecycle operations."
    );

export const ZCreateWorkflowInput = buildCreateWorkflowInput(ZWorkflowDefinitionInput);
export type TCreateWorkflowInput = z.infer<typeof ZCreateWorkflowInput>;

/** `ZCreateWorkflowInput` rejecting unknown keys inside `definition` too; for MCP writes. */
export const ZCreateWorkflowInputStrict = buildCreateWorkflowInput(ZWorkflowDefinitionInputStrict);

export const ZPatchWorkflowInput = buildPatchWorkflowInput(ZWorkflowDefinitionInput);
export type TPatchWorkflowInput = z.infer<typeof ZPatchWorkflowInput>;

/** The PATCH request body: `ZPatchWorkflowInput` plus the echoed server-owned fields (ENG-3080). */
export const ZPatchWorkflowBody = buildPatchWorkflowBody(ZWorkflowDefinitionInput);
/** `ZPatchWorkflowBody` rejecting unknown keys inside `definition` too; for MCP writes. */
export const ZPatchWorkflowBodyStrict = buildPatchWorkflowBody(ZWorkflowDefinitionInputStrict);
export type TPatchWorkflowBody = z.infer<typeof ZPatchWorkflowBody>;

export const ZDuplicateWorkflowInput = z
  .strictObject({
    name: ZWorkflowName.optional().describe(
      "Optional name for the duplicate. If omitted, the server generates a copy-suffixed name."
    ),
  })
  .describe("Duplicates a workflow as a new draft with empty run and version history.");
export type TDuplicateWorkflowInput = z.infer<typeof ZDuplicateWorkflowInput>;

export const ZTestWorkflowInput = z
  .strictObject({
    responseId: z
      .cuid2()
      .optional()
      .describe(
        "Optional existing response (from the trigger's survey) to replay as dry-run sample data. When omitted, the server synthesizes a sample payload."
      ),
    idempotencyKey: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe(
        "Route-agnostic form of the Idempotency-Key header. Unique per workflow; retries with the same key return the previously created run."
      ),
  })
  .describe("Creates an asynchronous dry run that validates and mocks execution without side effects.");
export type TTestWorkflowInput = z.infer<typeof ZTestWorkflowInput>;

export const ZWorkflowSortBy = z.enum(["createdAt", "updatedAt", "name"]);
export type TWorkflowSortBy = z.infer<typeof ZWorkflowSortBy>;

export const ZListWorkflowsInput = z
  .strictObject({
    workspaceId: z.cuid2(),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional().describe("Opaque cursor from the previous page's meta.nextCursor."),
    statusIn: z
      .array(ZWorkflowStatus)
      .min(1)
      .optional()
      .describe("Parsed form of filter[status][in]. Omitting it returns every status except archived."),
    nameContains: zPostgresText()
      .min(1)
      .max(512)
      .optional()
      .describe("Parsed form of filter[name][contains]; case-insensitive substring match."),
    sortBy: ZWorkflowSortBy.default("updatedAt").describe(
      "The cursor token is bound to the selected sort order."
    ),
    includeTotalCount: z
      .boolean()
      .default(false)
      .describe(
        "Parsed form of includeTotalCount. When true, meta.totalCount is the number of workflows matching the same filters across all pages; otherwise it is null."
      ),
  })
  .describe("Lists workflow list items for a workspace.");
export type TListWorkflowsInput = z.infer<typeof ZListWorkflowsInput>;

export const ZListWorkflowRunsInput = z
  .strictObject({
    workspaceId: z.cuid2(),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).optional().describe("Opaque cursor from the previous page's meta.nextCursor."),
    workflowId: z.cuid2().optional().describe("Returns only runs of this workflow."),
    responseId: z.cuid2().optional().describe("Returns only runs triggered by this survey response."),
    statusIn: z.array(ZWorkflowRunStatus).min(1).optional().describe("Parsed form of filter[status][in]."),
    triggerTypeIn: z
      .array(ZWorkflowTriggerType)
      .min(1)
      .optional()
      .describe("Parsed form of filter[triggerType][in]."),
    isDryRun: z
      .boolean()
      .optional()
      .describe("Parsed form of filter[isDryRun][eq]. Omit to return real and dry runs."),
  })
  .describe("Lists workflow run summaries for a workspace, newest first.");
export type TListWorkflowRunsInput = z.infer<typeof ZListWorkflowRunsInput>;
