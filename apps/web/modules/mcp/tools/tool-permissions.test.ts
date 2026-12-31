import type { AuthInfo } from "@modelcontextprotocol/server";
import { describe, expect, test, vi } from "vitest";
import { type TMcpPermissionRequirement, getMcpPermissionScope } from "../permissions";
import {
  DECLARED_PERMISSIONS,
  SCOPES_BEFORE_PERMISSIONS,
  type TDeclaredGate,
  type TScopeGate,
} from "./tool-permission-expectations";

/**
 * Every MCP tool's declared permissions, checked against the scopes each tool was gated on before tools
 * declared permissions (ENG-7148). The table below was captured from the scope-based registrations, so
 * this proves the switch kept every tool allowed and refused for exactly the same scopes, and it pins
 * the roster: a tool added or removed without updating it fails here.
 *
 * It walks every registration across the tool modules, as `tool-annotations.test.ts` does.
 */

type TDeclared =
  | readonly TMcpPermissionRequirement[]
  | { anyOf: readonly TMcpPermissionRequirement[] }
  | { byInput: (input: unknown, authInfo: AuthInfo | undefined) => readonly TMcpPermissionRequirement[] };

const registrations = vi.hoisted((): { name: string; permissions: TDeclared }[] => []);

vi.mock("./guard-permissions", () => ({
  registerMcpTool: (_server: unknown, name: string, _config: unknown, permissions: TDeclared) => {
    registrations.push({ name, permissions });
  },
}));
// Importing the real response operations pulls in modules that do not load under the unit setup; the
// declarations under test do not depend on them.
vi.mock("@/app/api/v3/responses/lib/operations", () => ({}));
vi.mock("@/app/api/v3/responses/lib/validate-operations", () => ({}));
vi.mock("@/app/api/internal/tags/lib/operations", () => ({}));

const VIEWER = { extra: { dashboardViewerOnly: true } } as unknown as AuthInfo;
const NOT_VIEWER = { extra: {} } as unknown as AuthInfo;

const toScopes = (requirements: readonly TMcpPermissionRequirement[]): string[] => [
  ...new Set(requirements.map(getMcpPermissionScope)),
];

const toScopeGate = (permissions: TDeclared): TScopeGate => {
  if ("anyOf" in permissions) return { anyOf: toScopes(permissions.anyOf) };
  if ("byInput" in permissions) {
    return {
      byInput: {
        viewerWithDashboard: toScopes(permissions.byInput({ dashboardId: "d" }, VIEWER)),
        viewerNoDashboard: toScopes(permissions.byInput({}, VIEWER)),
        otherWithDashboard: toScopes(permissions.byInput({ dashboardId: "d" }, NOT_VIEWER)),
        otherNoDashboard: toScopes(permissions.byInput({}, NOT_VIEWER)),
      },
    };
  }
  return toScopes(permissions);
};

const toPermissionNames = (requirements: readonly TMcpPermissionRequirement[]): string[] =>
  requirements.map(({ permission, level }) => `${permission}:${level}`);

const toDeclaredGate = (permissions: TDeclared): TDeclaredGate => {
  if ("anyOf" in permissions) return { anyOf: toPermissionNames(permissions.anyOf) };
  if ("byInput" in permissions) {
    return {
      byInput: {
        viewerWithDashboard: toPermissionNames(permissions.byInput({ dashboardId: "d" }, VIEWER)),
        viewerNoDashboard: toPermissionNames(permissions.byInput({}, VIEWER)),
        otherWithDashboard: toPermissionNames(permissions.byInput({ dashboardId: "d" }, NOT_VIEWER)),
        otherNoDashboard: toPermissionNames(permissions.byInput({}, NOT_VIEWER)),
      },
    };
  }
  return toPermissionNames(permissions);
};

const loadRegistrations = async () => {
  const [surveys, workflows, workspaces, feedbackRecords, responses, creatives, dashboards, tags] =
    await Promise.all([
      import("./surveys"),
      import("./workflows"),
      import("./workspaces"),
      import("./feedback-records"),
      import("./responses"),
      import("./creatives"),
      import("./dashboards"),
      import("./tags"),
    ]);
  const server = { registerTool: vi.fn() } as unknown as Parameters<typeof surveys.registerSurveyTools>[0];
  surveys.registerSurveyTools(server);
  workflows.registerWorkflowTools(server);
  workspaces.registerWorkspaceTools(server);
  feedbackRecords.registerFeedbackRecordTools(server);
  responses.registerResponseTools(server);
  creatives.registerCreativeTools(server);
  dashboards.registerDashboardTools(server);
  tags.registerTagTools(server);
  (await import("./audience")).registerAudienceTools(server);
  (await import("./contacts")).registerContactTools(server);
  (await import("./contact-attribute-keys")).registerContactAttributeKeyTools(server);
  (await import("./segments")).registerSegmentTools(server);
  (await import("./member-attributes")).registerMemberAttributeTools(server);
  (await import("./contact-directories")).registerContactDirectoryTools(server);
  (await import("./access-settings")).registerAccessSettingsTools(server);
  (await import("./knowledge-graphs")).registerKnowledgeGraphTools(server);
  (await import("./taxonomy")).registerTaxonomyTools(server);
  (await import("./invites")).registerSurveyInviteTools(server);
  (await import("./distributions")).registerSurveyDistributionTools(server);
  (await import("./preview-link")).registerSurveyPreviewLinkTools(server);
  (await import("./brand-kits")).registerBrandKitTools(server);
  (await import("./embedded-data")).registerEmbeddedDataTools(server);
  return registrations;
};

describe("MCP tool permissions", () => {
  test("gate every tool on exactly the scopes it was gated on before", { timeout: 120_000 }, async () => {
    const tools = await loadRegistrations();

    expect(
      Object.fromEntries(tools.map(({ name, permissions }) => [name, toScopeGate(permissions)]))
    ).toEqual(SCOPES_BEFORE_PERMISSIONS);
  });

  test("declare exactly the permissions each tool needs", { timeout: 120_000 }, async () => {
    const tools = await loadRegistrations();

    expect(
      Object.fromEntries(tools.map(({ name, permissions }) => [name, toDeclaredGate(permissions)]))
    ).toEqual(DECLARED_PERMISSIONS);
  });

  // D2: Charts: Read is the one bar for a chart definition; chart numbers need Feedback records too.
  test(
    "chart definitions declare Charts, and chart numbers Charts and Feedback records",
    { timeout: 120_000 },
    async () => {
      const tools = new Map((await loadRegistrations()).map(({ name, permissions }) => [name, permissions]));
      const chartAndRecords = [
        { permission: "charts", level: "read" },
        { permission: "feedbackRecords", level: "read" },
      ];

      for (const name of ["list_chart_fields", "preview_chart", "list_chart_field_values"]) {
        expect(tools.get(name), name).toEqual(chartAndRecords);
      }
      for (const name of ["list_charts", "get_chart"]) {
        expect(tools.get(name), name).toEqual([{ permission: "charts", level: "read" }]);
      }
      // Outside a Dashboard viewer's read through a dashboard (ADR-0025), chart data needs both too.
      const getChartData = tools.get("get_chart_data") as Extract<TDeclared, { byInput: unknown }>;
      expect(getChartData.byInput({ chartId: "c" }, NOT_VIEWER)).toEqual(chartAndRecords);
      expect(getChartData.byInput({ chartId: "c", dashboardId: "d" }, VIEWER)).toEqual([
        { permission: "dashboards", level: "read" },
      ]);
    }
  );

  // ENG-7746: `data.targeting.segmentId` attaches a saved segment, as `set_survey_segment` does.
  test(
    "patch_survey needs Segments: Read only when data.targeting names a segmentId",
    { timeout: 120_000 },
    async () => {
      const tools = new Map((await loadRegistrations()).map(({ name, permissions }) => [name, permissions]));
      const patchSurvey = tools.get("patch_survey") as Extract<TDeclared, { byInput: unknown }>;
      const surveyId = "clxx1234567890123456789012";

      expect(
        patchSurvey.byInput(
          { surveyId, data: { targeting: { segmentId: "clsgshared0000000000000001" } } },
          NOT_VIEWER
        )
      ).toEqual([
        { permission: "surveys", level: "write" },
        { permission: "segments", level: "read" },
      ]);
      for (const data of [{ name: "Renamed" }, { targeting: { filters: [] } }, { targeting: null }]) {
        expect(patchSurvey.byInput({ surveyId, data }, NOT_VIEWER), JSON.stringify(data)).toEqual([
          { permission: "surveys", level: "write" },
        ]);
      }
    }
  );

  // ENG-7746: new filters retarget every survey on the segment, the effect `set_survey_segment` has.
  test("update_segment needs Surveys: Write only when it sends filters", { timeout: 120_000 }, async () => {
    const tools = new Map((await loadRegistrations()).map(({ name, permissions }) => [name, permissions]));
    const updateSegment = tools.get("update_segment") as Extract<TDeclared, { byInput: unknown }>;
    const address = {
      contactDirectoryId: "cldir1234567890123456789",
      segmentId: "clsg1234567890123456789012",
    };
    const base = [
      { permission: "segments", level: "write" },
      { permission: "contactAttributes", level: "read" },
    ];

    expect(updateSegment.byInput({ ...address, filters: [] }, NOT_VIEWER)).toEqual([
      ...base,
      { permission: "surveys", level: "write" },
    ]);
    expect(updateSegment.byInput({ ...address, title: "Renamed" }, NOT_VIEWER)).toEqual(base);
  });

  // A tool declares every permission whose data it returns, not only the one it is named after.
  test.each([
    // Contacts come with their attribute values.
    [
      "list_contacts",
      [
        { permission: "contacts", level: "read" },
        { permission: "contactAttributes", level: "read" },
      ],
    ],
    // A segment's filters carry literal attribute values.
    [
      "list_segments",
      [
        { permission: "segments", level: "read" },
        { permission: "contactAttributes", level: "read" },
      ],
    ],
    // Workflow runs: Read alone, so an upgraded `workflows:read` client keeps it (spec story 40); the
    // respondent-derived fields are left out without Responses: Read (workflows.respondent-data.test.ts).
    ["get_workflow_run", [{ permission: "workflowRuns", level: "read" }]],
  ])("%s declares the data it returns", { timeout: 120_000 }, async (name, expected) => {
    const tools = new Map(
      (await loadRegistrations()).map(({ name: toolName, permissions }) => [toolName, permissions])
    );
    expect(tools.get(name)).toEqual(expected);
  });
});
