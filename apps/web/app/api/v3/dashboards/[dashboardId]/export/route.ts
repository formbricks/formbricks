/**
 * GET /api/v3/dashboards/{dashboardId}/export — the dashboard's data as an Excel file, one sheet per chart,
 * narrowed by the date range and filters of the request (ENG-8568).
 *
 * `rateLimit: false` because the operation charges its own budget. It has no MCP tool: a file of thousands
 * of responses is for a person, and an agent reads the same numbers chart by chart.
 */
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ConcurrencyLimiter } from "@/app/lib/api/concurrency-limiter";
import { exportV3Dashboard } from "../../lib/export-operations";
import { ZV3DashboardExportQuery, ZV3DashboardIdParams } from "../../lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A file is built in memory, so a server process builds few at once, and one per person. */
const exportConcurrency = new ConcurrencyLimiter(4, { maxPerKey: 1 });

export const GET = withV3ApiWrapper({
  auth: "both",
  rateLimit: false,
  schemas: { params: ZV3DashboardIdParams, query: ZV3DashboardExportQuery },
  action: "exported",
  targetType: "dashboard",
  concurrency: { limiter: exportConcurrency, retryAfterSeconds: 5 },
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    exportV3Dashboard({
      dashboardId: parsedInput.params.dashboardId,
      query: parsedInput.query,
      viewAs: parsedInput.query.viewAs,
      authentication,
      requestId,
      instance,
      auditLog,
    }),
});
