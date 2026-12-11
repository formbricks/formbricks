import type { AuthInfo } from "@modelcontextprotocol/server";
import { describe, expect, test, vi } from "vitest";
import { type TMcpPermissionRequirement, getMcpPermissionScope } from "../permissions";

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
vi.mock("@/app/api/v3/tags/lib/operations", () => ({}));

type TScopeGate =
  | string[]
  | { anyOf: string[] }
  | {
      byInput: {
        viewerWithDashboard: string[];
        viewerNoDashboard: string[];
        otherWithDashboard: string[];
        otherNoDashboard: string[];
      };
    };

/** A tool's declared permissions in the shape of `TScopeGate`, as `permission:level`. */
type TDeclaredGate = TScopeGate;

/**
 * The scope gate of every tool before ENG-7148, in registration order. Deliberate changes since: the
 * dashboard and widget writes that answer with charts also need `dashboards:read` (Charts: Read), as
 * `get_dashboard` does, so a dashboards write can't read chart definitions a read would withhold; and
 * `list_charts` / `get_chart` need only `dashboards:read` (Charts: Read is the one bar for a chart
 * definition, D2), where they needed `feedbackRecords:read` too. `get_survey_visibility` is read-only but
 * was first gated at Surveys: Write; ENG-4109 lowers it to Read because the operation's
 * `survey.change_visibility` gate is what limits who may read its payload. `set_survey_segment` also needs
 * `audience:read` (Segments: Read, ENG-7746) for the segment it targets, and so does `patch_survey` when
 * its `data.targeting` names a `segmentId` (pinned in its own test below).
 */
const SCOPES_BEFORE_PERMISSIONS: Record<string, TScopeGate> = {
  list_surveys: ["surveys:read"],
  get_survey: ["surveys:read"],
  create_survey: ["surveys:write"],
  generate_survey: ["surveys:write"],
  // ENG-7264: a new tool, spending AI like generate_survey.
  import_survey_text: ["surveys:write"],
  validate_survey: ["surveys:read"],
  patch_survey: {
    byInput: {
      viewerWithDashboard: ["surveys:write"],
      viewerNoDashboard: ["surveys:write"],
      otherWithDashboard: ["surveys:write"],
      otherNoDashboard: ["surveys:write"],
    },
  },
  // ENG-7746: targets a survey at a saved segment: Surveys: Write on that survey (ENG-7269), and Segments:
  // Read, since it names a segment of the directory and acts on what that segment holds.
  set_survey_segment: ["surveys:write", "audience:read"],
  edit_survey_blocks: ["surveys:write"],
  set_survey_block_order: ["surveys:write"],
  get_survey_visibility: ["surveys:read"],
  set_survey_visibility: ["surveys:write"],
  delete_survey: ["surveys:write"],
  archive_survey: ["surveys:write"],
  restore_survey: ["surveys:write"],
  list_workflows: ["workflows:read"],
  get_workflow: ["workflows:read"],
  list_workflow_runs: ["workflows:read"],
  // workflows:read alone (spec story 40): without Responses: Read it leaves out the respondent-derived
  // fields instead of refusing.
  get_workflow_run: ["workflows:read"],
  test_workflow: ["workflows:read"],
  create_workflow: ["workflows:write"],
  patch_workflow: ["workflows:write"],
  duplicate_workflow: ["workflows:write"],
  delete_workflow: ["workflows:write"],
  enable_workflow: ["workflows:write"],
  disable_workflow: ["workflows:write"],
  archive_workflow: ["workflows:write"],
  unarchive_workflow: ["workflows:write"],
  get_webhook_url: ["workflows:write"],
  regenerate_webhook_url: ["workflows:write"],
  set_sample_payload: ["workflows:write"],
  send_test_request: ["workflows:write"],
  set_expected_response: ["workflows:write"],
  run_test: ["workflows:write"],
  // ENG-7153: any permission at Read, in registry order; the same six scopes as before.
  list_workspaces: {
    anyOf: [
      "surveys:read",
      "responses:read",
      "workflows:read",
      "dashboards:read",
      "feedbackRecords:read",
      "audience:read",
      "organization:read",
    ],
  },
  get_workspace_custom_css: ["surveys:read"],
  patch_workspace_custom_css: ["surveys:write"],
  list_feedback_datasets: ["feedbackRecords:read"],
  list_feedback_records: ["feedbackRecords:read"],
  count_feedback_records: ["feedbackRecords:read"],
  get_feedback_record: ["feedbackRecords:read"],
  create_feedback_record: ["feedbackRecords:write"],
  create_feedback_records: ["feedbackRecords:write"],
  update_feedback_record: ["feedbackRecords:write"],
  delete_feedback_record: ["feedbackRecords:write"],
  search_feedback_records: ["feedbackRecords:read"],
  find_similar_feedback_records: ["feedbackRecords:read"],
  list_responses: ["responses:read"],
  count_responses: ["responses:read"],
  get_response: ["responses:read"],
  validate_response: ["responses:write"],
  create_response: ["responses:write"],
  update_response: ["responses:write"],
  delete_response: ["responses:write"],
  batch_delete_responses: ["responses:write"],
  set_responses_outcome: ["responses:write"],
  list_creatives: ["surveys:read"],
  get_creative: ["surveys:read"],
  get_creative_stats: ["surveys:read"],
  create_creative: ["surveys:write"],
  patch_creative: ["surveys:write"],
  delete_creative: ["surveys:write"],
  duplicate_creative: ["surveys:write"],
  archive_creative: ["surveys:write"],
  restore_creative: ["surveys:write"],
  list_chart_fields: ["dashboards:read", "feedbackRecords:read"],
  list_charts: ["dashboards:read"],
  get_chart: ["dashboards:read"],
  preview_chart: ["dashboards:read", "feedbackRecords:read"],
  create_chart: ["dashboards:write"],
  update_chart: ["dashboards:write"],
  get_chart_data: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read", "feedbackRecords:read"],
      otherWithDashboard: ["dashboards:read", "feedbackRecords:read"],
      otherNoDashboard: ["dashboards:read", "feedbackRecords:read"],
    },
  },
  list_dashboard_filter_fields: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read"],
      otherWithDashboard: ["dashboards:read", "feedbackRecords:read"],
      otherNoDashboard: ["dashboards:read", "feedbackRecords:read"],
    },
  },
  list_dashboard_filter_values: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read"],
      otherWithDashboard: ["dashboards:read", "feedbackRecords:read"],
      otherNoDashboard: ["dashboards:read", "feedbackRecords:read"],
    },
  },
  list_chart_field_values: ["dashboards:read", "feedbackRecords:read"],
  list_dashboards: ["dashboards:read"],
  get_dashboard: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read"],
      otherWithDashboard: ["dashboards:read"],
      otherNoDashboard: ["dashboards:read"],
    },
  },
  create_dashboard: ["dashboards:write"],
  update_dashboard: ["dashboards:write", "dashboards:read"],
  duplicate_dashboard: ["dashboards:write", "dashboards:read"],
  add_chart_to_dashboard: ["dashboards:write", "dashboards:read"],
  update_widget: ["dashboards:write", "dashboards:read"],
  remove_chart_from_dashboard: ["dashboards:write"],
  add_dashboard_block: ["dashboards:write"],
  create_dashboard_page: ["dashboards:write"],
  update_dashboard_page: ["dashboards:write"],
  delete_dashboard_page: ["dashboards:write"],
  update_dashboard_layout: ["dashboards:write", "dashboards:read"],
  set_dashboard_filters: ["dashboards:write", "dashboards:read"],
  duplicate_chart: {
    byInput: {
      viewerWithDashboard: ["dashboards:write"],
      viewerNoDashboard: ["dashboards:write"],
      otherWithDashboard: ["dashboards:write"],
      otherNoDashboard: ["dashboards:write"],
    },
  },
  list_tags: ["responses:read"],
  update_tag: ["responses:write"],
  merge_tags: ["responses:write"],
  // ENG-7151: new tools, on the new read-only family.
  list_contacts: ["audience:read"],
  list_contact_attribute_keys: ["audience:read"],
  list_contact_attribute_values: ["audience:read"],
  list_segments: ["audience:read"],
  list_action_classes: ["audience:read"],
  // ENG-7746: contact reads and writes; the writes are the first audience:write tools.
  get_contact: ["audience:read"],
  create_contact: ["audience:write", "audience:read"],
  update_contact: ["audience:write", "audience:read"],
  bulk_upsert_contacts: ["audience:write"],
  get_segment: ["audience:read"],
  create_segment: ["audience:write", "audience:read"],
  // Filters retarget every survey on the segment: they also need Surveys: Write (pinned in its own test).
  update_segment: {
    byInput: {
      viewerWithDashboard: ["audience:write", "audience:read"],
      viewerNoDashboard: ["audience:write", "audience:read"],
      otherWithDashboard: ["audience:write", "audience:read"],
      otherNoDashboard: ["audience:write", "audience:read"],
    },
  },
  get_contact_attribute_key: ["audience:read"],
  create_contact_attribute_key: ["audience:write"],
  update_contact_attribute_key: ["audience:write"],
  list_member_attribute_keys: ["organization:read"],
  list_member_attributes: ["organization:read"],
  // ENG-7746: new tools on the organization family.
  list_contact_directories: ["organization:read"],
  get_contact_directory: ["organization:read"],
  create_contact_directory: ["organization:write"],
  update_contact_directory: ["organization:write"],
  archive_contact_directory: ["organization:write"],
  restore_contact_directory: ["organization:write"],
  list_contact_directory_targeted_surveys: ["organization:read", "surveys:read"],
  link_workspace_to_contact_directory: ["organization:write"],
  unlink_workspace_from_contact_directory: ["organization:write", "surveys:write"],
  get_team_dashboard_limits: ["organization:read"],
  get_dashboard_viewer_access: ["organization:read"],
  // ENG-7789: survey invites, on the surveys family (Invites permission).
  list_survey_invites: ["surveys:read"],
  get_survey_invite: ["surveys:read"],
  create_survey_invites: ["surveys:write"],
  update_survey_invite: ["surveys:write"],
  revoke_survey_invite: ["surveys:write"],
  delete_survey_invite: ["surveys:write"],
  // ENG-7674: new tools on the existing Survey styling permission (surveys family).
  list_brand_kits: ["surveys:read"],
  get_brand_kit: ["surveys:read"],
  create_brand_kit: ["surveys:write"],
  patch_brand_kit: ["surveys:write"],
  delete_brand_kit: ["surveys:write"],
  set_workspace_default_brand_kit: ["surveys:write"],
  set_organization_default_brand_kit: ["surveys:write"],
};

/**
 * Every tool's declared permissions, exactly, as `permission:level`. The scope table above can't tell two
 * permissions of one scope family apart (Tags and Responses both map to `responses:*`), so a tool moved to
 * the wrong permission of its family would still pass it; this one fails.
 */
const DECLARED_PERMISSIONS: Record<string, TDeclaredGate> = {
  list_surveys: ["surveys:read"],
  get_survey: ["surveys:read"],
  create_survey: ["surveys:write"],
  generate_survey: ["surveys:write"],
  // ENG-7264: a new tool, spending AI like generate_survey.
  import_survey_text: ["surveys:write"],
  validate_survey: ["surveys:read"],
  patch_survey: {
    byInput: {
      viewerWithDashboard: ["surveys:write"],
      viewerNoDashboard: ["surveys:write"],
      otherWithDashboard: ["surveys:write"],
      otherNoDashboard: ["surveys:write"],
    },
  },
  // ENG-7746: Surveys: Write on the survey (ENG-7269) and Segments: Read on the segment it is targeted at.
  set_survey_segment: ["surveys:write", "segments:read"],
  edit_survey_blocks: ["surveys:write"],
  set_survey_block_order: ["surveys:write"],
  get_survey_visibility: ["surveys:read"],
  set_survey_visibility: ["surveys:write"],
  delete_survey: ["surveys:write"],
  archive_survey: ["surveys:write"],
  restore_survey: ["surveys:write"],
  list_workflows: ["workflows:read"],
  get_workflow: ["workflows:read"],
  list_workflow_runs: ["workflowRuns:read"],
  get_workflow_run: ["workflowRuns:read"],
  test_workflow: ["workflows:read"],
  create_workflow: ["workflows:write"],
  patch_workflow: ["workflows:write"],
  duplicate_workflow: ["workflows:write"],
  delete_workflow: ["workflows:write"],
  enable_workflow: ["workflows:write"],
  disable_workflow: ["workflows:write"],
  archive_workflow: ["workflows:write"],
  unarchive_workflow: ["workflows:write"],
  get_webhook_url: ["workflows:write"],
  regenerate_webhook_url: ["workflows:write"],
  set_sample_payload: ["workflows:write"],
  send_test_request: ["workflows:write"],
  set_expected_response: ["workflows:write"],
  run_test: ["workflows:write"],
  list_workspaces: {
    anyOf: [
      "surveys:read",
      "creatives:read",
      "surveyStyling:read",
      "invites:read",
      "responses:read",
      "tags:read",
      "workflows:read",
      "workflowRuns:read",
      "charts:read",
      "dashboards:read",
      "feedbackRecords:read",
      "feedbackDatasets:read",
      "contacts:read",
      "contactAttributes:read",
      "segments:read",
      "actionClasses:read",
      "memberAttributes:read",
      "accessSettings:read",
      "contactDirectories:read",
    ],
  },
  get_workspace_custom_css: ["surveyStyling:read"],
  patch_workspace_custom_css: ["surveyStyling:write"],
  list_feedback_datasets: ["feedbackDatasets:read"],
  list_feedback_records: ["feedbackRecords:read"],
  count_feedback_records: ["feedbackRecords:read"],
  get_feedback_record: ["feedbackRecords:read"],
  create_feedback_record: ["feedbackRecords:write"],
  create_feedback_records: ["feedbackRecords:write"],
  update_feedback_record: ["feedbackRecords:write"],
  delete_feedback_record: ["feedbackRecords:write"],
  search_feedback_records: ["feedbackRecords:read"],
  find_similar_feedback_records: ["feedbackRecords:read"],
  list_responses: ["responses:read"],
  count_responses: ["responses:read"],
  get_response: ["responses:read"],
  validate_response: ["responses:write"],
  create_response: ["responses:write"],
  update_response: ["responses:write"],
  set_responses_outcome: ["responses:write"],
  delete_response: ["responses:write"],
  batch_delete_responses: ["responses:write"],
  list_creatives: ["creatives:read"],
  get_creative: ["creatives:read"],
  get_creative_stats: ["creatives:read"],
  create_creative: ["creatives:write"],
  patch_creative: ["creatives:write"],
  delete_creative: ["creatives:write"],
  duplicate_creative: ["creatives:write"],
  archive_creative: ["creatives:write"],
  restore_creative: ["creatives:write"],
  list_chart_fields: ["charts:read", "feedbackRecords:read"],
  list_charts: ["charts:read"],
  get_chart: ["charts:read"],
  preview_chart: ["charts:read", "feedbackRecords:read"],
  create_chart: ["charts:write"],
  update_chart: ["charts:write"],
  get_chart_data: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["charts:read", "feedbackRecords:read"],
      otherWithDashboard: ["charts:read", "feedbackRecords:read"],
      otherNoDashboard: ["charts:read", "feedbackRecords:read"],
    },
  },
  list_dashboard_filter_fields: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read"],
      otherWithDashboard: ["dashboards:read", "feedbackRecords:read"],
      otherNoDashboard: ["dashboards:read", "feedbackRecords:read"],
    },
  },
  list_dashboard_filter_values: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read"],
      otherWithDashboard: ["dashboards:read", "feedbackRecords:read"],
      otherNoDashboard: ["dashboards:read", "feedbackRecords:read"],
    },
  },
  list_chart_field_values: ["charts:read", "feedbackRecords:read"],
  list_dashboards: ["dashboards:read"],
  get_dashboard: {
    byInput: {
      viewerWithDashboard: ["dashboards:read"],
      viewerNoDashboard: ["dashboards:read"],
      otherWithDashboard: ["dashboards:read", "charts:read"],
      otherNoDashboard: ["dashboards:read", "charts:read"],
    },
  },
  create_dashboard: ["dashboards:write"],
  update_dashboard: ["dashboards:write", "charts:read"],
  duplicate_dashboard: ["dashboards:write", "charts:read"],
  add_chart_to_dashboard: ["dashboards:write", "charts:read"],
  update_widget: ["dashboards:write", "charts:read"],
  remove_chart_from_dashboard: ["dashboards:write"],
  add_dashboard_block: ["dashboards:write"],
  create_dashboard_page: ["dashboards:write"],
  update_dashboard_page: ["dashboards:write"],
  delete_dashboard_page: ["dashboards:write"],
  update_dashboard_layout: ["dashboards:write", "charts:read"],
  set_dashboard_filters: ["dashboards:write", "charts:read"],
  duplicate_chart: {
    byInput: {
      viewerWithDashboard: ["charts:write", "dashboards:write"],
      viewerNoDashboard: ["charts:write"],
      otherWithDashboard: ["charts:write", "dashboards:write"],
      otherNoDashboard: ["charts:write"],
    },
  },
  list_tags: ["tags:read"],
  update_tag: ["tags:write"],
  merge_tags: ["tags:write"],
  list_contacts: ["contacts:read", "contactAttributes:read"],
  get_contact: ["contacts:read", "contactAttributes:read"],
  create_contact: ["contacts:write", "contactAttributes:read"],
  update_contact: ["contacts:write", "contactAttributes:read"],
  bulk_upsert_contacts: ["contacts:write", "contactAttributes:write"],
  get_segment: ["segments:read", "contactAttributes:read"],
  create_segment: ["segments:write", "contactAttributes:read"],
  update_segment: {
    byInput: {
      viewerWithDashboard: ["segments:write", "contactAttributes:read"],
      viewerNoDashboard: ["segments:write", "contactAttributes:read"],
      otherWithDashboard: ["segments:write", "contactAttributes:read"],
      otherNoDashboard: ["segments:write", "contactAttributes:read"],
    },
  },
  get_contact_attribute_key: ["contactAttributes:read"],
  create_contact_attribute_key: ["contactAttributes:write"],
  update_contact_attribute_key: ["contactAttributes:write"],
  list_contact_attribute_keys: ["contactAttributes:read"],
  list_contact_attribute_values: ["contactAttributes:read"],
  list_segments: ["segments:read", "contactAttributes:read"],
  list_action_classes: ["actionClasses:read"],
  list_member_attribute_keys: ["memberAttributes:read"],
  list_member_attributes: ["memberAttributes:read"],
  list_contact_directories: ["contactDirectories:read"],
  get_contact_directory: ["contactDirectories:read"],
  create_contact_directory: ["contactDirectories:write"],
  update_contact_directory: ["contactDirectories:write"],
  archive_contact_directory: ["contactDirectories:write"],
  restore_contact_directory: ["contactDirectories:write"],
  list_contact_directory_targeted_surveys: ["contactDirectories:read", "surveys:read"],
  link_workspace_to_contact_directory: ["contactDirectories:write"],
  unlink_workspace_from_contact_directory: ["contactDirectories:write", "surveys:write"],
  get_team_dashboard_limits: ["accessSettings:read"],
  get_dashboard_viewer_access: ["accessSettings:read"],
  list_survey_invites: ["invites:read"],
  get_survey_invite: ["invites:read"],
  create_survey_invites: ["invites:write"],
  update_survey_invite: ["invites:write"],
  revoke_survey_invite: ["invites:write"],
  delete_survey_invite: ["invites:write"],
  list_brand_kits: ["surveyStyling:read"],
  get_brand_kit: ["surveyStyling:read"],
  create_brand_kit: ["surveyStyling:write"],
  patch_brand_kit: ["surveyStyling:write"],
  delete_brand_kit: ["surveyStyling:write"],
  set_workspace_default_brand_kit: ["surveyStyling:write"],
  set_organization_default_brand_kit: ["surveyStyling:write"],
};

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
  (await import("./invites")).registerSurveyInviteTools(server);
  (await import("./brand-kits")).registerBrandKitTools(server);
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
    // respondent-derived fields are left out without Responses: Read (workflows.test.ts).
    ["get_workflow_run", [{ permission: "workflowRuns", level: "read" }]],
  ])("%s declares the data it returns", { timeout: 120_000 }, async (name, expected) => {
    const tools = new Map((await loadRegistrations()).map(({ name, permissions }) => [name, permissions]));
    expect(tools.get(name)).toEqual(expected);
  });
});
