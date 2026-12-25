import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createTestDashboard, createTestWidget } from "@/integration/dashboard-rows";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import { trimScopesForDashboardViewer } from "@/modules/auth/lib/dashboard-viewer-oauth-scopes";
import { MCP_OAUTH_SCOPES } from "@/modules/auth/lib/oauth-urls";
import { getMcpGrantPermissionsForScopes } from "./grant";
import { registerCreativeTools } from "./tools/creatives";
import { registerDashboardTools } from "./tools/dashboards";
import { registerFeedbackRecordTools } from "./tools/feedback-records";
import { registerResponseTools } from "./tools/responses";
import { registerSurveyTools } from "./tools/surveys";
import { registerTagTools } from "./tools/tags";
import { registerWorkflowTools } from "./tools/workflows";
import { registerWorkspaceTools } from "./tools/workspaces";

/**
 * ENG-6903 against real PostgreSQL and SpiceDB: a Dashboard viewer's MCP token (consent narrowed it to
 * dashboards:read) reaches its workspaces' dashboards and nothing else. Every registered tool is called
 * through its scope guard; the ones the scope admits are refused by the operation behind them.
 */

vi.mock("@cubejs-client/core", async (importOriginal) =>
  (await import("@/integration/cube-fake")).fakeCubeModule(await importOriginal())
);
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsDashboardsEnabled: vi.fn(() => Promise.resolve(true)),
  getIsDashboardViewerRoleEnabled: vi.fn(() => Promise.resolve(true)),
  getAccessControlPermission: vi.fn(() => Promise.resolve(true)),
}));

type TToolHandler = (input: unknown, ctx: unknown) => Promise<CallToolResult>;

const tools = new Map<string, TToolHandler>();
const fakeServer = {
  registerTool: (name: string, _config: unknown, handler: TToolHandler) => tools.set(name, handler),
} as unknown as McpServer;
for (const register of [
  registerSurveyTools,
  registerWorkflowTools,
  registerWorkspaceTools,
  registerFeedbackRecordTools,
  registerResponseTools,
  registerCreativeTools,
  registerDashboardTools,
  registerTagTools,
]) {
  register(fakeServer);
}

/** The dashboard reads a viewer's token may use; every other tool must refuse it. */
const VIEWER_TOOLS = new Set([
  "list_workspaces",
  "list_dashboards",
  "get_dashboard",
  "get_chart_data",
  "list_dashboard_filter_fields",
  "list_dashboard_filter_values",
]);
const FILTER_ID = "clfi000000000000000000001";

let fixture: TDashboardsFixture;
const ids = { viewer: "", dashboard: "", chart: "", survey: "" };

/** What the viewer's consent narrowed the token to, and the grant Allow saved from it (ENG-7149). */
const VIEWER_SCOPES = trimScopesForDashboardViewer([...MCP_OAUTH_SCOPES]);
const VIEWER_GRANT = { access: "all", permissions: getMcpGrantPermissionsForScopes(VIEWER_SCOPES) } as const;

const call = (name: string, input: Record<string, unknown>) => {
  const handler = tools.get(name);
  if (!handler) throw new Error(`no tool ${name}`);
  return handler(input, {
    http: {
      authInfo: {
        token: "oauth:viewer",
        clientId: "client",
        scopes: VIEWER_SCOPES,
        extra: {
          formbricksAuthentication: sessionOf(ids.viewer),
          requestId: "req",
          authMethod: "oauth",
          dashboardViewerOnly: true,
          grant: VIEWER_GRANT,
        },
      },
    },
  });
};

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  const user = await prisma.user.create({ data: { email: "mcp-viewer@viewer.test", name: "Viewer" } });
  ids.viewer = user.id;
  await prisma.membership.create({
    data: {
      accepted: true,
      organizationId: fixture.organizationId,
      role: "dashboard_viewer",
      userId: user.id,
    },
  });
  const team = await prisma.team.create({
    data: { name: "MCP viewers", organizationId: fixture.organizationId },
  });
  await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: user.id } });
  await prisma.workspaceTeam.create({
    data: { permission: "read", teamId: team.id, workspaceId: fixture.workspaceId },
  });

  ids.chart = (
    await prisma.chart.create({
      data: {
        name: "C",
        type: "bar",
        workspaceId: fixture.workspaceId,
        feedbackDirectoryId: fixture.datasetId,
        query: { measures: ["FeedbackRecords.count"] },
        config: {},
      },
    })
  ).id;
  ids.dashboard = (
    await createTestDashboard({
      data: {
        name: "D",
        workspaceId: fixture.workspaceId,
        createdBy: fixture.users.owner,
        filters: [
          {
            id: FILTER_ID,
            field: "FeedbackRecords.sourceName",
            operator: "equals",
            label: "Source",
            values: ["Web"],
          },
        ],
      },
    })
  ).id;
  await createTestWidget({
    data: { dashboardId: ids.dashboard, chartId: ids.chart, layout: { x: 0, y: 0, w: 4, h: 3 }, order: 0 },
  });
  ids.survey = (await prisma.survey.create({ data: { name: "S", workspaceId: fixture.workspaceId } })).id;

  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

describe("a Dashboard viewer's MCP token", () => {
  test("lists only the workspaces its team is granted", async () => {
    // The handler is called directly, past the SDK's input validation, so the schema's default page size
    // is passed as the SDK would apply it (as list_dashboards' `limit` is below).
    const result = await call("list_workspaces", { limit: 50 });

    expect(result.isError).toBeFalsy();
    const ids_ = ((result.structuredContent as { data: { id: string }[] }).data ?? []).map(({ id }) => id);
    expect(ids_).toEqual([fixture.workspaceId]);
  });

  test("lists and reads the granted workspace's dashboards", async () => {
    const listed = await call("list_dashboards", { workspaceId: fixture.workspaceId, limit: 20 });
    expect(listed.isError).toBeFalsy();

    const read = await call("get_dashboard", { dashboardId: ids.dashboard });
    expect(read.isError).toBeFalsy();
  });

  test("reads a saved chart's data through its dashboard with dashboards:read alone (ADR-0025)", async () => {
    const result = await call("get_chart_data", { dashboardId: ids.dashboard, chartId: ids.chart });
    expect(result.isError, JSON.stringify(result).slice(0, 300)).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: { rows: expect.any(Array) } });
  });

  test("lists a dashboard filter's values with dashboards:read alone", async () => {
    const result = await call("list_dashboard_filter_values", {
      dashboardId: ids.dashboard,
      field: "FeedbackRecords.sourceName",
    });
    expect(result.isError, JSON.stringify(result).slice(0, 300)).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: { values: expect.any(Array), hasMore: false } });
  });

  test("lists the dashboard's embedded-data filter fields with dashboards:read alone", async () => {
    const result = await call("list_dashboard_filter_fields", { dashboardId: ids.dashboard });
    expect(result.isError, JSON.stringify(result).slice(0, 300)).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: { fields: expect.any(Array) } });
  });

  test("is refused a chart read without its dashboard", async () => {
    const result = await call("get_chart_data", { chartId: ids.chart });
    expect(result.isError).toBe(true);
    // The role caps it, so the refusal says so rather than asking for a reconnect that can't help.
    expect(JSON.stringify(result)).toMatch(
      /Dashboard viewer role can't give this MCP client Feedback records: Read/
    );
    expect(JSON.stringify(result)).not.toMatch(/reconnect the client and give it/);
  });

  test("is refused the dashboards of a workspace its team is not granted", async () => {
    const listed = await call("list_dashboards", { workspaceId: fixture.otherWorkspaceId, limit: 20 });
    expect(listed.isError).toBe(true);
  });

  test("every other tool refuses it", async () => {
    const input = {
      workspaceId: fixture.workspaceId,
      datasetId: fixture.datasetId,
      dashboardId: ids.dashboard,
      chartId: ids.chart,
      surveyId: ids.survey,
      field: "sourceName",
      name: "X",
      type: "bar",
      query: { measures: ["FeedbackRecords.count"] },
    };

    const others = [...tools.keys()].filter((name) => !VIEWER_TOOLS.has(name));
    expect(others.length).toBeGreaterThan(40);
    for (const name of others) {
      const result = await call(name, input);
      expect(result.isError, `${name} answered ${JSON.stringify(result).slice(0, 300)}`).toBe(true);
      // The refusal is the scope guard's or the operation's 403, never a successful payload.
      expect(JSON.stringify(result), name).toMatch(/insufficient_scope|forbidden|not authorized|403/i);
    }
  }, 120_000);
});
