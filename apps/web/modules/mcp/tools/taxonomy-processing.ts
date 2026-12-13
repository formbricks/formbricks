import type { McpServer } from "@modelcontextprotocol/server";
import {
  zGenerateTaxonomyRequest,
  zGetTaxonomyJobV3Path,
  zGetTaxonomyJobV3Query,
  zRefreshTaxonomyRequest,
  zResumeTaxonomyRequest,
  zTopicProcessingJob,
} from "@formbricks/api-v3-schemas";
import { generateV3Taxonomy } from "@/app/api/v3/taxonomy/lib/generation-operation";
import {
  getV3TaxonomyJob,
  refreshV3Taxonomy,
  resumeV3TaxonomyJob,
} from "@/app/api/v3/taxonomy/lib/job-operations";
import { MCP_API_ROUTE } from "@/modules/mcp/constants";
import { responseToMcpToolResult } from "../errors";
import { registerMcpTool } from "./guard-permissions";
import { mcpToolOutput } from "./output-schemas";
import { runMcpMutation } from "./run-mcp-mutation";
import { describeTaxonomyInput } from "./taxonomy-inputs";
import { READ_ANNOTATIONS, WRITE_ANNOTATIONS, toolContext } from "./tool-context";

const ZRead = zGetTaxonomyJobV3Query.strict().extend(zGetTaxonomyJobV3Path.shape);
const ZResume = zResumeTaxonomyRequest.extend(zGetTaxonomyJobV3Path.shape);
const outputSchema = mcpToolOutput(zTopicProcessingJob);
const writeAnnotations = { ...WRITE_ANNOTATIONS, idempotentHint: true };

/** Durable processing operates on the live public dataset; private draft authority stays app-only. */
export function registerTaxonomyProcessingTools(server: McpServer): void {
  registerMcpTool(
    server,
    "generate_topics",
    {
      title: "Generate the first Topic tree",
      description:
        "Generate the first shared tree from at least 200 eligible original answers. Requires management of the workspace and its assigned dataset. Retries coalesce with current initial work. Read progress with get_topic_job; use Refresh for a live tree. Start over remains app-only.",
      inputSchema: describeTaxonomyInput(zGenerateTaxonomyRequest),
      outputSchema,
      annotations: writeAnnotations,
      audit: { action: "created", targetType: "taxonomyTopic", targetIdArg: "datasetId" },
    },
    [{ permission: "feedbackRecords", level: "write" }],
    async (input, ctx) =>
      runMcpMutation(ctx, { action: "created", resource: "taxonomyTopic" }, (context) =>
        generateV3Taxonomy({ ...context, body: input, instance: MCP_API_ROUTE })
      )
  );

  registerMcpTool(
    server,
    "get_topic_job",
    {
      title: "Read Topic processing progress",
      description:
        "Read phase, original-answer coverage and processing-window usage for a public Topic job. Private Start over work is unavailable. Requires current access to the assigned dataset.",
      inputSchema: describeTaxonomyInput(ZRead),
      outputSchema,
      annotations: READ_ANNOTATIONS,
    },
    [{ permission: "feedbackRecords", level: "read" }],
    async (input, ctx) => {
      const context = toolContext(ctx);
      return responseToMcpToolResult(await getV3TaxonomyJob({ ...context, ...input }), context.requestId);
    }
  );

  registerMcpTool(
    server,
    "refresh_topics",
    {
      title: "Refresh Topics",
      description:
        "Discover supported additions and classify frozen eligible history while preserving curated structure and established matches. Requires current workspace and dataset management. Reuse mutationId only for identical retries; read progress with get_topic_job.",
      inputSchema: describeTaxonomyInput(zRefreshTaxonomyRequest),
      outputSchema,
      annotations: writeAnnotations,
      audit: { action: "updated", targetType: "taxonomyTopic", targetIdArg: "treeId" },
    },
    [{ permission: "feedbackRecords", level: "write" }],
    async (input, ctx) =>
      runMcpMutation(ctx, { action: "updated", resource: "taxonomyTopic" }, (context) =>
        refreshV3Taxonomy({ ...context, body: input, instance: MCP_API_ROUTE })
      )
  );

  registerMcpTool(
    server,
    "resume_topic_job",
    {
      title: "Resume unfinished Topic processing",
      description:
        "Grant one configured window to a budget-paused public job or unfinished failed/unsupported/incomplete live-tree work with resumable: true. Keeps its cutoff, completed checkpoints and input attempts; exhausted inputs cannot retry. Requires current management, organization AI opt-in and a reviewed revision; tree, context and sources are rechecked. Reuse mutationId only for identical retries. Private Start over work is unavailable.",
      inputSchema: describeTaxonomyInput(ZResume),
      outputSchema,
      annotations: writeAnnotations,
      audit: { action: "updated", targetType: "taxonomyTopic", targetIdArg: "jobId" },
    },
    [{ permission: "feedbackRecords", level: "write" }],
    async (input, ctx) => {
      const { jobId, ...body } = input;
      return runMcpMutation(ctx, { action: "updated", resource: "taxonomyTopic" }, (context) =>
        resumeV3TaxonomyJob({ ...context, jobId, body, instance: MCP_API_ROUTE })
      );
    }
  );
}
