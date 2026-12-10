import type { McpServer } from "@modelcontextprotocol/server";
import {
  zGetTaxonomyJobV3Path,
  zGetTaxonomyJobV3Query,
  zRefreshTaxonomyRequest,
  zResumeTaxonomyRequest,
  zTopicProcessingJob,
} from "@formbricks/api-v3-schemas";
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
import { READ_ANNOTATIONS, WRITE_ANNOTATIONS, toolContext } from "./tool-context";

const ZRead = zGetTaxonomyJobV3Query.strict().extend(zGetTaxonomyJobV3Path.shape);
const ZResume = zResumeTaxonomyRequest.extend(zGetTaxonomyJobV3Path.shape);
const outputSchema = mcpToolOutput(zTopicProcessingJob);
const writeAnnotations = { ...WRITE_ANNOTATIONS, idempotentHint: true };

/** Durable processing operates on the live public dataset; private draft authority stays app-only. */
export function registerTaxonomyProcessingTools(server: McpServer): void {
  registerMcpTool(
    server,
    "get_topic_job",
    {
      title: "Read Topic processing progress",
      description:
        "Read phase, original-answer coverage and processing-window usage for a public Topic job. Private Start over work is unavailable. Requires current access to the assigned dataset.",
      inputSchema: ZRead,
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
      inputSchema: zRefreshTaxonomyRequest,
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
        "Explicitly grant one configured processing window to a public processing-budget incomplete job. Keeps the frozen cutoff, completed checkpoints and attempts. Requires current management and a reviewed revision. Reuse mutationId for an identical retry; changed snapshots require fresh work. Private Start over work is unavailable.",
      inputSchema: ZResume,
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
