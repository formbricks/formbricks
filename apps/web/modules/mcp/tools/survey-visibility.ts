import type { McpServer } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { applyV3OperationRateLimit } from "@/app/api/v3/lib/operation-rate-limit";
import { problemBadRequest } from "@/app/api/v3/lib/response";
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
import { runMcpMutation } from "./run-mcp-mutation";
import {
  type TMcpListSurveyCollaboratorCandidatesInput,
  type TMcpSetSurveyVisibilityInput,
  type TMcpSurveyIdInput,
  ZMcpListSurveyCollaboratorCandidatesInput,
  ZMcpSetSurveyVisibilityInput,
  ZMcpSurveyIdInput,
} from "./schemas";
import {
  ZMcpSurveyCollaboratorCandidatesOutput,
  ZMcpSurveyVisibilityChangeOutput,
  ZMcpSurveyVisibilityStateOutput,
} from "./survey-output-schemas";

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

/** The tools that read and change who can see a survey. */
export function registerSurveyVisibilityTools(server: McpServer): void {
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
}
