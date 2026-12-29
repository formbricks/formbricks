import type { McpServer } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { applyV3OperationRateLimit } from "@/app/api/v3/lib/operation-rate-limit";
import { problemBadRequest } from "@/app/api/v3/lib/response";
import { generateV3Survey } from "@/app/api/v3/surveys/generate/operations";
import {
  archiveV3Survey,
  createV3SurveyResponseFromRawInput,
  editV3SurveyBlocksResponse,
  getV3Survey,
  listV3Surveys,
  patchV3SurveyResponse,
  restoreV3Survey,
  setV3SurveyBlockOrderResponse,
  validateV3SurveyFromRawInput,
  withGeneratedInsertIds,
} from "@/app/api/v3/surveys/lib/operations";
import { listV3SurveyCollaboratorCandidates } from "@/app/api/v3/surveys/visibility/collaborator-candidates";
import { describeRequestedCollaborators } from "@/app/api/v3/surveys/visibility/collaborator-labels";
import { changeV3SurveyVisibility, getV3SurveyVisibility } from "@/app/api/v3/surveys/visibility/operations";
import { ZV3SurveyCollaboratorCandidatesQuery } from "@/app/api/v3/surveys/visibility/schemas";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { getMcpAuthentication, getMcpRequestId, getMcpToolAuthInfo } from "../auth";
import { responseToMcpToolResult } from "../errors";
import { isApiKeyCaller } from "./confirm-gate";
import { runConfirmedDelete } from "./delete-confirmation";
import { registerMcpTool } from "./guard-permissions";
import { mapJsonResponseBody } from "./json-response";
import { isRecord } from "./redacted-result";
import { runMcpMutation } from "./run-mcp-mutation";
import {
  type TMcpArchiveSurveyInput,
  type TMcpCreateSurveyInput,
  type TMcpEditSurveyBlocksInput,
  type TMcpGenerateSurveyInput,
  type TMcpGetSurveyInput,
  type TMcpListSurveyCollaboratorCandidatesInput,
  type TMcpListSurveysInput,
  type TMcpPatchSurveyInput,
  type TMcpSetSurveyBlockOrderInput,
  type TMcpSetSurveySegmentInput,
  type TMcpSetSurveyVisibilityInput,
  type TMcpSurveyIdInput,
  type TMcpValidateSurveyInput,
  ZMcpArchiveSurveyInput,
  ZMcpCreateSurveyInput,
  ZMcpEditSurveyBlocksInput,
  ZMcpGenerateSurveyInput,
  ZMcpGetSurveyInput,
  ZMcpListSurveyCollaboratorCandidatesInput,
  ZMcpListSurveysInput,
  ZMcpPatchSurveyInput,
  ZMcpSetSurveyBlockOrderInput,
  ZMcpSetSurveySegmentInput,
  ZMcpSetSurveyVisibilityInput,
  ZMcpSurveyIdInput,
  ZMcpValidateSurveyInput,
} from "./schemas";
import { registerImportSurveyTextTool } from "./survey-import-text";
import { projectSurveyResponse } from "./survey-outline";
import {
  ZMcpGeneratedSurveyOutput,
  ZMcpSurveyCollaboratorCandidatesOutput,
  ZMcpSurveyLifecycleOutput,
  ZMcpSurveyVisibilityChangeOutput,
  ZMcpSurveyVisibilityStateOutput,
} from "./survey-output-schemas";
import { surveyResultForCaller } from "./survey-targeting";
import { DESTRUCTIVE_WRITE_ANNOTATIONS } from "./tool-context";

/**
 * What a `set_survey_visibility` call would share, for the user to agree to, or `null` when it shares
 * nothing. The key binds the agreement to this exact list, as a digest (see `batchResourceKey`), and the
 * prompt says who every entry is (`names`, in the list's order): a client must not be able to have one
 * person approved and send another.
 */
const describeSurveySharing = ({
  surveyId,
  visibility,
  collaborators = [],
}: TMcpSetSurveyVisibilityInput): {
  prompt: (names: readonly string[]) => string;
  resourceKey: string;
} | null => {
  if (visibility !== "workspace" && collaborators.length === 0) return null;
  const entries = collaborators.map(({ type, id, permission }) => `${type} ${id} (${permission})`);
  return {
    prompt: (names) => {
      const audience = [
        ...(visibility === "workspace" ? ["everyone in the workspace"] : []),
        ...(names.length > 0 ? [`these collaborators: ${names.join(", ")}`] : []),
      ];
      return `Share survey ${surveyId} and its responses with ${audience.join(", and keep it shared with ")}?`;
    },
    resourceKey:
      entries.length === 0
        ? `${surveyId}->workspace`
        : `${surveyId}->${visibility}:${createHash("sha256").update(entries.join("\u0000")).digest("hex")}`,
  };
};

export function buildListSurveysSearchParams(input: TMcpListSurveysInput): URLSearchParams {
  const searchParams = new URLSearchParams();

  searchParams.set("workspaceId", input.workspaceId);
  searchParams.set("limit", String(input.limit ?? 20));

  if (input.cursor) {
    searchParams.set("cursor", input.cursor);
  }

  if (!(input.includeTotalCount ?? true)) {
    searchParams.set("includeTotalCount", "false");
  }

  if (input.sortBy) {
    searchParams.set("sortBy", input.sortBy);
  }

  if (input.filter?.name?.contains) {
    searchParams.set("filter[name][contains]", input.filter.name.contains);
  }

  input.filter?.status?.in?.forEach((status) => {
    searchParams.append("filter[status][in]", status);
  });

  input.filter?.type?.in?.forEach((type) => {
    searchParams.append("filter[type][in]", type);
  });

  return searchParams;
}

/**
 * Project a successful survey-resource response down to what an editing agent actually needs.
 *
 * The full resource is ~15k tokens on a large survey; returning it from every write would refill the
 * agent's context as fast as the whole-array patch it replaces. `updatedAt` is deliberately kept —
 * it is the `expectedUpdatedAt` for the next call, so edits chain without another read. `warnings`
 * describes the request rather than the resource, so it stays a top-level sibling of `data` exactly
 * as the v3 body carries it, and `visibility` rides along when the resource has it (it is how a caller
 * learns a create landed restricted). REST keeps the full resource (AIP-144); this projection is
 * MCP-only, where context is the scarce resource.
 */
function conciseSurveyResponse(response: Response, applied: Record<string, unknown> = {}): Promise<Response> {
  return mapJsonResponseBody<{
    data?: Record<string, unknown> & { blocks?: unknown; visibility?: unknown };
    requestId?: string;
    warnings?: unknown;
  }>(response, (body) => {
    const data = body.data ?? {};
    return {
      data: {
        id: data.id,
        updatedAt: data.updatedAt,
        blockCount: Array.isArray(data.blocks) ? data.blocks.length : undefined,
        ...(data.visibility === undefined ? {} : { visibility: data.visibility }),
        ...applied,
      },
      ...(body.warnings === undefined ? {} : { warnings: body.warnings }),
      requestId: body.requestId,
    };
  });
}

/** True when a `patch_survey` input's `data.targeting` names a `segmentId` (a saved segment to attach). */
const patchTargetsSegment = (input: unknown): boolean =>
  isRecord(input) &&
  isRecord(input.data) &&
  isRecord(input.data.targeting) &&
  "segmentId" in input.data.targeting;

export function registerSurveyTools(server: McpServer): void {
  registerMcpTool(
    server,
    "list_surveys",
    {
      title: "List surveys",
      description:
        "List surveys in a Formbricks workspace using the v3 Surveys API contract. Archived surveys are left out unless `filter.status.in` includes `archived`.",
      inputSchema: ZMcpListSurveysInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "read" }],
    async (input: TMcpListSurveysInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await listV3Surveys({
        searchParams: buildListSurveysSearchParams(input),
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return surveyResultForCaller(authInfo, await responseToMcpToolResult(response, requestId));
    }
  );

  registerMcpTool(
    server,
    "get_survey",
    {
      title: "Get survey",
      description:
        "Get one Formbricks survey using the v3 Surveys API contract, including its custom CSS source (`customCss`). An app survey's `targeting` (segment filters, which name contact attribute values) is left out unless the user's grant gives Segments and Contact attributes: Read. For a large survey, read `response_format: outline` first (block and element ids, types, codes, short headlines and counts of conditions and logic rules), then fetch only the blocks you edit with `blockIds`.",
      inputSchema: ZMcpGetSurveyInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "read" }],
    async (input: TMcpGetSurveyInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await getV3Survey({
        surveyId: input.surveyId,
        lang: input.lang,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return surveyResultForCaller(
        authInfo,
        await responseToMcpToolResult(await projectSurveyResponse(response, input), requestId)
      );
    }
  );

  registerMcpTool(
    server,
    "create_survey",
    {
      title: "Create survey",
      description:
        "Create a Formbricks link survey using the v3 Surveys API contract. Optional `customCss` source is processed by the server; removed constructs come back as top-level `warnings`. Optional create-only `visibility` sets who can read it (see the field). Declare Embedded Data with typed `embeddedFields` (library fields linked by `key`) or the legacy `variables` / `hiddenFields`. Optional `startLogic` holds rules that run before the first question (screen out to an ending, jump to a block, set a value from URL parameters). For a long survey, such as a questionnaire read from a document, create it with its first block and settings, then add the remaining blocks with edit_survey_blocks `insert` ops a few blocks per call, passing each returned `updatedAt` as the next `expectedUpdatedAt`: a rejected call then costs one small batch, and its errors point into a payload you can read. If you cannot build the survey document yourself, use import_survey_text with the questionnaire's text, or ask the user to use Import in the Formbricks survey editor. Returns a concise acknowledgement by default — `id`, `updatedAt` (the next call's `expectedUpdatedAt`), `blockCount`, `visibility` and any `warnings`; pass response_format: detailed for the full survey resource.",
      inputSchema: ZMcpCreateSurveyInput,
      audit: { action: "created", targetType: "survey" },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpCreateSurveyInput, ctx) => {
      // `response_format` is an MCP projection switch, not part of the v3 survey document; forwarding it
      // would rely on the v3 body parse stripping it.
      const { response_format: responseFormat, ...body } = input;

      return surveyResultForCaller(
        getMcpToolAuthInfo(ctx),
        await runMcpMutation(
          ctx,
          { action: "created", resource: "survey", logContext: { workspaceId: input.workspaceId } },
          async ({ authentication, requestId, auditLog }) => {
            const response = await createV3SurveyResponseFromRawInput({
              body,
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
            });

            return responseFormat === "detailed" ? response : conciseSurveyResponse(response);
          }
        )
      );
    }
  );

  // Persists nothing, but declares Surveys: Write like the REST route (`readWrite` on the workspace):
  // each call runs a model on the organization's AI budget, which a read-only connection must not spend.
  // The operation charges the same 10/min budget the route does and checks the AI toggle and entitlement.
  registerMcpTool(
    server,
    "generate_survey",
    {
      title: "Generate survey draft",
      description: [
        "Draft a survey from a plain-language prompt with the workspace organization's AI. Saves nothing:",
        "review the returned `payload`, then pass it to create_survey to save it. `validation` says whether",
        "create_survey would accept it as is. Limited to 10 calls a minute; needs AI enabled for the organization.",
      ].join(" "),
      inputSchema: ZMcpGenerateSurveyInput,
      outputSchema: ZMcpGeneratedSurveyOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpGenerateSurveyInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await generateV3Survey({
        body: input,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );

  registerImportSurveyTextTool(server);

  registerMcpTool(
    server,
    "validate_survey",
    {
      title: "Validate survey",
      description:
        "Validate a v3 survey create or patch payload, or custom CSS alone (operation customCss: compiled result and warnings), without writing anything.",
      inputSchema: ZMcpValidateSurveyInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "read" }],
    async (input: TMcpValidateSurveyInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      // validate_survey never persists changes (readOnlyHint) — a dry-run validation of a create or
      // patch payload only needs read access, and validateV3Survey gates at "read" to match. The
      // actual write permission is enforced when create_survey / patch_survey run.
      const response = await validateV3SurveyFromRawInput({
        body: input,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );

  registerMcpTool(
    server,
    "patch_survey",
    {
      title: "Patch survey",
      description: [
        "Update survey-level fields — name, status, languages, showLanguageSwitch, autoSelectLanguage, endings, welcomeCard, embeddedFields (typed Embedded Data; the legacy variables and hiddenFields are derived from it), startLogic (rules before the first question), customCss, brandKitId (a brand kit available in the survey's workspace, from list_brand_kits) — using the v3 Surveys API patch contract.",
        "On a survey that is not a draft and already has responses, nothing changes until you pass confirm: true: the call returns the editor's caution text instead, so show it to the user and retry only after they agree.",
        "For block changes prefer edit_survey_blocks (update, insert, remove) or set_survey_block_order (reorder): they address blocks by id, cost a fraction of the tokens, and cannot drop a block by omission.",
        "Provided top-level arrays and objects replace that whole subtree, so a partial `blocks` array deletes every block it leaves out.",
        "The full get_survey output can be sent back unchanged; `updatedAt` is then an optimistic-concurrency precondition and a mismatch returns 409.",
        "App surveys: `distribution.showConditions` limits when a triggered survey shows (page URL lists, referrer, query parameter, pages viewed, time on site, visited URLs, device, browser, window width); `distribution` replaces as a whole, so send the full object from get_survey.",
        "How often one person sees an app survey is `distribution.displayOption`: displayOnce (only once), displayMultiple (until they respond), displaySome (up to `displayLimit` times or until they respond), respondMultiple (always, also after they respond). To show it at intervals until they respond, send displayOnce with `distribution.displayIntervalDays` (1-365 days after they last saw this survey); it is refused with any other option, and left out it means only once. `distribution.recontactDays` is something else: the survey's own Cooldown Period, the days since the person last saw any survey (null: the workspace's; 0: ignore it). Both waits apply.",
        "Returns a concise acknowledgement by default — `id`, `updatedAt` (the next call's `expectedUpdatedAt`), `blockCount`, `visibility` and any `warnings`; pass response_format: detailed for the full survey resource.",
      ].join(" "),
      inputSchema: ZMcpPatchSurveyInput,
      audit: { action: "updated", targetType: "survey", targetIdArg: "surveyId" },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    // `data.targeting.segmentId` attaches a saved segment, as `set_survey_segment` does: the same
    // Segments: Read on top of Surveys: Write.
    {
      byInput: (input) =>
        patchTargetsSegment(input)
          ? [
              { permission: "surveys", level: "write" },
              { permission: "segments", level: "read" },
            ]
          : [{ permission: "surveys", level: "write" }],
    },
    async (input: TMcpPatchSurveyInput, ctx) => {
      const { surveyId, data, response_format: responseFormat, confirm } = input;

      return surveyResultForCaller(
        getMcpToolAuthInfo(ctx),
        await runMcpMutation(
          ctx,
          { action: "updated", resource: "survey", logContext: { surveyId } },
          async ({ authentication, requestId, auditLog }) => {
            // `response_format` is a sibling of `data`, so the v3 patch body is already just the payload.
            const response = await patchV3SurveyResponse({
              surveyId,
              body: data,
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
              writeConfirmation: { confirmed: confirm === true },
            });

            return responseFormat === "detailed" ? response : conciseSurveyResponse(response);
          }
        )
      );
    }
  );

  registerMcpTool(
    server,
    "set_survey_segment",
    {
      title: "Target survey at saved segment",
      description: [
        "Target an app survey at a saved segment of its workspace's contact directory, replacing the survey's own filters: it then shows to whoever the segment matches. Risky: it changes which real people see the survey, so confirm the survey and the segment with the user first.",
        "Find segments with list_segments. Sending the segment the survey already has changes nothing. To give the survey its own filters again, send targeting.filters with patch_survey: the survey leaves the segment, which stays as it is.",
        "On a survey that is not a draft and already has responses, nothing changes until you pass confirm: true. Pass expectedUpdatedAt (the survey's updatedAt) to refuse the change with 409 if the survey changed since you read it.",
        "Returns a concise acknowledgement: id, updatedAt (the next call's expectedUpdatedAt) and segmentId.",
      ].join(" "),
      inputSchema: ZMcpSetSurveySegmentInput,
      audit: { action: "updated", targetType: "survey", targetIdArg: "surveyId" },
      // The survey's own filters are discarded when it moves to the segment: not recoverable.
      annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    },
    // The segment is the directory's, read and acted on by name: Segments: Read as well as Surveys: Write.
    [
      { permission: "surveys", level: "write" },
      { permission: "segments", level: "read" },
    ],
    async (input: TMcpSetSurveySegmentInput, ctx) => {
      const { surveyId, segmentId, expectedUpdatedAt, confirm } = input;

      return await runMcpMutation(
        ctx,
        { action: "updated", resource: "survey", logContext: { surveyId } },
        async ({ authentication, requestId, auditLog }) => {
          // The v3 survey PATCH with `targeting.segmentId`: one gate for REST and MCP. A round-tripped
          // `updatedAt` is that PATCH's precondition.
          const response = await patchV3SurveyResponse({
            surveyId,
            body: {
              targeting: { segmentId },
              ...(expectedUpdatedAt === undefined ? {} : { updatedAt: expectedUpdatedAt }),
            },
            authentication,
            requestId,
            instance: MCP_API_ROUTE,
            auditLog,
            writeConfirmation: { confirmed: confirm === true },
          });

          return conciseSurveyResponse(response, { segmentId });
        }
      );
    }
  );

  registerMcpTool(
    server,
    "edit_survey_blocks",
    {
      title: "Edit survey blocks",
      description: [
        "Preferred tool for changing a survey's questions: update, insert or remove whole blocks by id without resending the others.",
        "Use it for any wording, add or delete change — patch_survey would resend every block to alter one.",
        "Operations apply in order and atomically — either all of them land or none do.",
        "Call get_survey first and pass its `updatedAt` as `expectedUpdatedAt`; on a 409 re-read and retry.",
        "Each op's `block` is a full block in the survey document shape: the id rule, `optionsCopiedFrom` without `choices`, `rowsShownIf` and the validation rule types are described on create_survey's and patch_survey's `blocks`.",
        "An `update` replaces the whole block, so build it from a fresh read — anything you omit is dropped, and block content must carry every configured language.",
        "An inserted block gets every id it omits generated — its own, its elements', options', rules', conditions' and actions'. Send an id for anything the same request refers to (a later op's `after` anchor, or a condition inside the block that names one of its elements): a generated id only comes back in the response, and the concise response's `applied` lists inserted block ids only, so request `response_format: detailed` or call `get_survey` to read generated element and option ids. An update keeps its elements' and options' ids (collected answers are keyed by them) and generates its rules', conditions' and actions' ids.",
        "Removing a block orphans any answers already collected for it, and the API cannot undo that — on a survey that is not a draft, confirm with the user before removing.",
        "On a survey that is not a draft and already has responses, nothing changes until you pass confirm: true: the call returns the editor's caution text instead, so show it to the user and retry only after they agree.",
      ].join(" "),
      inputSchema: ZMcpEditSurveyBlocksInput,
      audit: { action: "updated", targetType: "survey", targetIdArg: "surveyId" },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpEditSurveyBlocksInput, ctx) =>
      surveyResultForCaller(
        getMcpToolAuthInfo(ctx),
        await runMcpMutation(
          ctx,
          { action: "updated", resource: "survey", logContext: { surveyId: input.surveyId } },
          async ({ authentication, requestId, auditLog }) => {
            const { surveyId, response_format: responseFormat, confirm, ...body } = input;
            // Mint insert ids here rather than letting the operation do it alone, so `applied` can
            // report the id of a block the caller did not name — otherwise an agent inserts a block
            // and has no way to reference it without re-reading the survey. The helper is idempotent,
            // so the operation running it again is a no-op.
            const ops = withGeneratedInsertIds(body.ops);
            const response = await editV3SurveyBlocksResponse({
              surveyId,
              body: { ...body, ops },
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
              writeConfirmation: { confirmed: confirm === true },
            });

            return responseFormat === "detailed"
              ? response
              : conciseSurveyResponse(response, {
                  applied: ops.map((op) => ({ op: op.op, id: op.op === "insert" ? op.block.id : op.id })),
                });
          }
        )
      )
  );

  registerMcpTool(
    server,
    "set_survey_block_order",
    {
      title: "Set survey block order",
      description: [
        "Preferred tool for reordering a survey's questions — moving, swapping or promoting a block to first or last.",
        "List every block id exactly once, in the order you want.",
        "Cheaper and safer than resending the blocks through patch_survey: a missing or duplicated id is rejected, which catches a dropped block.",
        "Call get_survey first and pass its `updatedAt` as `expectedUpdatedAt`; on a 409 re-read and retry.",
        "To repeat a call safely, refresh `expectedUpdatedAt` from the previous response or omit it — reusing the old value is a stale precondition and returns 409, which is the precondition working, not the reorder failing.",
        "On a survey that is not a draft and already has responses, nothing changes until you pass confirm: true: the call returns the editor's caution text instead, so show it to the user and retry only after they agree.",
      ].join(" "),
      inputSchema: ZMcpSetSurveyBlockOrderInput,
      audit: { action: "updated", targetType: "survey", targetIdArg: "surveyId" },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        // Unlike patch_survey, the same `order` always yields the same survey, and an order that
        // already matches performs no write at all — so a repeat does not even move `updatedAt`.
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpSetSurveyBlockOrderInput, ctx) =>
      surveyResultForCaller(
        getMcpToolAuthInfo(ctx),
        await runMcpMutation(
          ctx,
          { action: "updated", resource: "survey", logContext: { surveyId: input.surveyId } },
          async ({ authentication, requestId, auditLog }) => {
            const { surveyId, response_format: responseFormat, confirm, ...body } = input;
            const response = await setV3SurveyBlockOrderResponse({
              surveyId,
              body,
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
              writeConfirmation: { confirmed: confirm === true },
            });

            return responseFormat === "detailed"
              ? response
              : conciseSurveyResponse(response, { order: body.order });
          }
        )
      )
  );

  registerMcpTool(
    server,
    "get_survey_visibility",
    {
      title: "Get survey visibility",
      description: [
        "Read a survey's visibility and what changing it would do: the enforced value (restricted or workspace), its owner, its collaborators (the teams and people it is shared with, each with the chosen level and the level in effect), whether you may manage it, the outbound connections that would block restricting it now (empty once the survey is settled at restricted with no change in flight), the people and responses a change affects, any change still in flight, and the values a change would act on now.",
        "Call this before set_survey_visibility and show the user the impact and any blockers first. Its `version` is the expectedVersion that call needs to change collaborators.",
        "Visibility changes need the survey visibility feature (Access Control) and are limited to the survey's owner, while they still hold read access to its workspace, or an organization owner/manager. API-key connections cannot read or change visibility. This tool needs Surveys: Read.",
      ].join(" "),
      inputSchema: ZMcpSurveyIdInput,
      outputSchema: ZMcpSurveyVisibilityStateOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "read" }],
    async (input: TMcpSurveyIdInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      const response = await getV3SurveyVisibility({
        surveyId: input.surveyId,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );

  registerMcpTool(
    server,
    "list_survey_collaborator_candidates",
    {
      title: "List survey collaborator candidates",
      description: [
        "List the teams and people a survey can be shared with through set_survey_visibility: teams with access to its workspace, then members of those teams. Organization owners and managers already see every survey and are not listed. The survey's owner may be listed but cannot be a collaborator.",
        "`workspaceAccess` is the highest level that team or person can have on the survey. Search by name or email; meta.truncated says more match than were returned.",
        "Limited to whoever may change the survey's visibility: its owner, or an organization owner/manager. API-key connections are refused. The result holds names and email addresses. This tool needs Surveys: Read.",
      ].join(" "),
      inputSchema: ZMcpListSurveyCollaboratorCandidatesInput,
      outputSchema: ZMcpSurveyCollaboratorCandidatesOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "read" }],
    async (input: TMcpListSurveyCollaboratorCandidatesInput, ctx) => {
      const authInfo = getMcpToolAuthInfo(ctx);
      const requestId = getMcpRequestId(authInfo);
      // The REST route parses this query in its wrapper; MCP has none, so the same schema runs here.
      const query = ZV3SurveyCollaboratorCandidatesQuery.safeParse({
        "filter[name][contains]": input.filter?.name?.contains,
        limit: input.limit,
      });
      if (!query.success) {
        return await responseToMcpToolResult(
          problemBadRequest(requestId, "Invalid query parameters", {
            invalid_params: query.error.issues.map((issue) => ({
              name: issue.path.join(".") || "query",
              reason: issue.message,
            })),
          }),
          requestId
        );
      }
      const response = await listV3SurveyCollaboratorCandidates({
        surveyId: input.surveyId,
        query: query.data,
        authentication: getMcpAuthentication(authInfo),
        requestId,
        instance: MCP_API_ROUTE,
      });

      return await responseToMcpToolResult(response, requestId);
    }
  );

  registerMcpTool(
    server,
    "set_survey_visibility",
    {
      title: "Set survey visibility",
      description: [
        "Change a survey between workspace visibility (everyone in the workspace can see it) and restricted (only its owner, its collaborators and organization owners/managers can see it), and set its collaborators: the teams and people a restricted survey is shared with, at Read or Write.",
        "`collaborators` replaces the whole list, saved together with the visibility or not at all. Start from the list get_survey_visibility returned, find teams and people with list_survey_collaborator_candidates, and pass that state's version as expectedVersion; 409 survey_visibility_changed means someone saved in between, so read it again and ask the user. Teams and people need access to the workspace (422 survey_collaborators_refused otherwise) and it caps their level. Collaborators are kept, without effect, while the survey is visible to the workspace.",
        "Call get_survey_visibility first and show the user the impact and blockers before restricting. A restriction is refused with a 409 while a webhook, integration, active feedback source, draft or enabled workflow, or non-archived creative uses the survey; archived creatives are unlinked by the restriction. A survey with no owner cannot be restricted (422): ask the user to duplicate it in the Formbricks app to get a restricted copy.",
        "Access the graph has not acknowledged yet (sharing with the workspace, a new collaborator or a higher level) answers 503 projection_pending: the change is stored and takes effect within a minute; the survey stays restricted, and closed to its collaborators, until then. Read the state again instead of sending collaborators a second time. Changes are limited to 10 per minute; a 429 asks you to wait before retrying.",
        "Needs the survey visibility feature (Access Control) and the survey's owner, while they still hold read access to its workspace, or an organization owner/manager. API-key connections are refused, and a non-owner workspace writer is refused even with Surveys: Write.",
        "Sharing (visibility workspace, or any collaborators) shows the survey's responses to others and cannot be taken back once read, so the user is asked to confirm first; `confirm` counts only when the client cannot show that prompt. Restricting without naming collaborators needs no confirmation. Each sharing call asks again, a retry after 503 or a survey already shared with the workspace included.",
      ].join(" "),
      inputSchema: ZMcpSetSurveyVisibilityInput,
      outputSchema: ZMcpSurveyVisibilityChangeOutput,
      audit: { action: "visibilityChanged", targetType: "survey", targetIdArg: "surveyId" },
      annotations: {
        readOnlyHint: false,
        // Can take a survey away from the workspace, and a restriction unlinks archived creatives.
        destructiveHint: true,
        // The same value is a no-op.
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpSetSurveyVisibilityInput, ctx) => {
      const change = () =>
        runMcpMutation(
          ctx,
          { action: "visibilityChanged", resource: "survey", logContext: { surveyId: input.surveyId } },
          async ({ authentication, requestId, auditLog }) => {
            // The REST route charges this budget in its wrapper, which an MCP call never passes, so the
            // tool charges the same one to the same principal: a workspace → restricted loop is capped at
            // 10/min per actor on both surfaces together (ENG-3282's freshness guard stays out of reach).
            const limited = await applyV3OperationRateLimit({
              config: rateLimitConfigs.api.v3SurveyVisibility,
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
            });
            if (limited) {
              // The wrapper does not audit its own 429s; neither does the tool.
              skipV3AuditLog(auditLog);
              return limited;
            }
            return changeV3SurveyVisibility({
              surveyId: input.surveyId,
              body: {
                visibility: input.visibility,
                collaborators: input.collaborators,
                expectedVersion: input.expectedVersion,
              },
              authentication,
              requestId,
              instance: MCP_API_ROUTE,
              auditLog,
            });
          }
        );

      // Restricting narrows who can read; an API key is refused by the operation either way, so it gets
      // that 403 now rather than a prompt it cannot answer.
      const sharing = describeSurveySharing(input);
      if (!sharing || isApiKeyCaller(ctx)) {
        return change();
      }

      let names: string[] = [];
      if (input.collaborators && input.collaborators.length > 0) {
        const authInfo = getMcpToolAuthInfo(ctx);
        const requestId = getMcpRequestId(authInfo);
        const described = await describeRequestedCollaborators({
          surveyId: input.surveyId,
          collaborators: input.collaborators,
          authentication: getMcpAuthentication(authInfo),
          requestId,
          instance: MCP_API_ROUTE,
        });
        // Someone who may not share the survey is told so instead of being asked, and learns no names.
        if (described.response) return responseToMcpToolResult(described.response, requestId);
        names = described.entries;
      }

      // Sharing exposes the responses to people who could not read them, which a later restriction cannot
      // take back, so text the user did not write must not be able to trigger it (finding 07).
      return runConfirmedDelete({
        tool: "set_survey_visibility",
        resourceKey: sharing.resourceKey,
        prompt: sharing.prompt(names),
        confirm: input.confirm,
        ctx,
        run: change,
        wording: { action: "Sharing", unchanged: "the survey's visibility did not change" },
      });
    }
  );

  registerMcpTool(
    server,
    "archive_survey",
    {
      title: "Archive survey",
      description:
        'Archive a survey: it leaves the default list, stops collecting responses (an in-progress survey is paused) and becomes read-only until restored. The user is asked to confirm first; `confirm` counts only when the client cannot show that prompt. Formbricks permanently deletes an archived survey and its responses at least 30 days after it was archived, unless a data-retention exemption holds it longer. Find it again with list_surveys and filter.status.in: ["archived"], then use restore_survey. Works on any survey, including legacy question-based ones, and archiving an already-archived survey changes nothing.',
      inputSchema: ZMcpArchiveSurveyInput,
      outputSchema: ZMcpSurveyLifecycleOutput,
      audit: { action: "archived", targetType: "survey", targetIdArg: "surveyId" },
      annotations: {
        readOnlyHint: false,
        // Takes the survey out of the default list and stops collection; reversible for 30 days.
        destructiveHint: true,
        // Archiving an archived survey is a no-op, and the purge clock is not restarted.
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    // Archiving pauses a live survey (responses that would arrive meanwhile are lost) and starts the purge
    // clock, so it confirms first (finding 07), drafts included.
    async (input: TMcpArchiveSurveyInput, ctx) =>
      runConfirmedDelete({
        tool: "archive_survey",
        resourceKey: input.surveyId,
        prompt: `Archive survey ${input.surveyId}? It stops collecting responses, and Formbricks permanently deletes it and its responses at least 30 days later unless it is restored.`,
        confirm: input.confirm,
        ctx,
        wording: { action: "Archiving", unchanged: "nothing was archived" },
        run: () =>
          runMcpMutation(
            ctx,
            { action: "archived", resource: "survey", logContext: { surveyId: input.surveyId } },
            ({ authentication, requestId, auditLog }) =>
              archiveV3Survey({
                surveyId: input.surveyId,
                authentication,
                requestId,
                instance: MCP_API_ROUTE,
                auditLog,
              })
          ),
      })
  );

  registerMcpTool(
    server,
    "restore_survey",
    {
      title: "Restore survey",
      description:
        "Restore an archived survey: it is listed and editable again, and keeps its status from before the restore, so a survey archived while in progress comes back paused. If a data-retention policy archived it, restoring gives it a fresh retention period. Restoring a survey that is not archived changes nothing. Idempotent.",
      inputSchema: ZMcpSurveyIdInput,
      outputSchema: ZMcpSurveyLifecycleOutput,
      audit: { action: "restored", targetType: "survey", targetIdArg: "surveyId" },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    [{ permission: "surveys", level: "write" }],
    async (input: TMcpSurveyIdInput, ctx) =>
      runMcpMutation(
        ctx,
        { action: "restored", resource: "survey", logContext: { surveyId: input.surveyId } },
        ({ authentication, requestId, auditLog }) =>
          restoreV3Survey({
            surveyId: input.surveyId,
            authentication,
            requestId,
            instance: MCP_API_ROUTE,
            auditLog,
          })
      )
  );
}
