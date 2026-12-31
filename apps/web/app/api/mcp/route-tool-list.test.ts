import { describe, expect, test } from "vitest";
import { POST, createMcpRequest, readMcpResponse } from "./route.test.fixtures";

describe("POST /api/mcp", () => {
  test("lists MCP tools for a valid API key", async () => {
    const response = await POST(
      createMcpRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        },
        {
          "x-request-id": "req_tools",
        }
      )
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("X-Request-Id")).toBe("req_tools");
    const message = await readMcpResponse(response);
    expect(message.result.tools.map((tool) => tool.name)).toEqual([
      "list_surveys",
      "get_survey",
      "create_survey",
      "generate_survey",
      "import_survey_text",
      "validate_survey",
      "patch_survey",
      "set_survey_segment",
      "edit_survey_blocks",
      "set_survey_block_order",
      "get_survey_visibility",
      "list_survey_collaborator_candidates",
      "set_survey_visibility",
      "archive_survey",
      "restore_survey",
      "list_workflows",
      "get_workflow",
      "list_workflow_runs",
      "get_workflow_run",
      "test_workflow",
      "create_workflow",
      "patch_workflow",
      "duplicate_workflow",
      "delete_workflow",
      "enable_workflow",
      "disable_workflow",
      "archive_workflow",
      "unarchive_workflow",
      "get_webhook_url",
      "regenerate_webhook_url",
      "set_sample_payload",
      "send_test_request",
      "set_expected_response",
      "run_test",
      "list_workspaces",
      "get_workspace_custom_css",
      "patch_workspace_custom_css",
      "list_brand_kits",
      "get_brand_kit",
      "create_brand_kit",
      "patch_brand_kit",
      "delete_brand_kit",
      "set_workspace_default_brand_kit",
      "set_organization_default_brand_kit",
      "list_feedback_datasets",
      "list_feedback_records",
      "count_feedback_records",
      "get_feedback_record",
      "create_feedback_record",
      "create_feedback_records",
      "update_feedback_record",
      "delete_feedback_record",
      "search_feedback_records",
      "find_similar_feedback_records",
      "list_responses",
      "count_responses",
      "get_response",
      "validate_response",
      "create_response",
      "update_response",
      "set_responses_outcome",
      "delete_response",
      "batch_delete_responses",
      "list_survey_invites",
      "get_survey_invite",
      "create_survey_invites",
      "update_survey_invite",
      "revoke_survey_invite",
      "delete_survey_invite",
      "list_survey_distributions",
      "get_survey_distribution",
      "create_survey_distribution",
      "update_survey_distribution",
      "publish_survey_distribution",
      "pause_survey_distribution",
      "resume_survey_distribution",
      "archive_survey_distribution",
      "unarchive_survey_distribution",
      "delete_survey_distribution",
      "get_survey_preview_link",
      "set_survey_preview_link",
      "reset_survey_preview_link",
      "list_embedded_data_fields",
      "create_embedded_data_fields",
      "update_embedded_data_field",
      "promote_survey_embedded_field",
      "list_tags",
      "update_tag",
      "merge_tags",
      "list_knowledge_graphs",
      "get_knowledge_graph",
      "create_knowledge_graph",
      "update_knowledge_graph",
      "get_knowledge_graph_archive_impact",
      "archive_knowledge_graph",
      "preview_knowledge_graph_assignment_group",
      "reassign_knowledge_graph_assignment_group",
      "get_topic_tree",
      "get_feedback_record_topic_assignments",
      "create_topic",
      "rename_topic",
      "move_topic",
      "merge_topics",
      "remove_topic",
      "generate_topics",
      "get_topic_job",
      "refresh_topics",
      "resume_topic_job",
      "get_weekly_topic_additions",
      "get_topic_automation",
      "set_topic_automation",

      "list_creatives",
      "get_creative",
      "get_creative_stats",
      "create_creative",
      "patch_creative",
      "delete_creative",
      "duplicate_creative",
      "archive_creative",
      "restore_creative",
      "list_chart_fields",
      "list_charts",
      "get_chart",
      "preview_chart",
      "create_chart",
      "update_chart",
      "get_chart_data",
      "list_dashboard_filter_fields",
      "list_dashboard_filter_values",
      "list_chart_field_values",
      "list_dashboards",
      "get_dashboard",
      "create_dashboard",
      "update_dashboard",
      "duplicate_dashboard",
      "add_chart_to_dashboard",
      "update_widget",
      "add_dashboard_block",
      "create_dashboard_page",
      "update_dashboard_page",
      "delete_dashboard_page",
      "remove_chart_from_dashboard",
      "update_dashboard_layout",
      "set_dashboard_filters",
      "duplicate_chart",
      "list_contacts",
      "list_contact_attribute_keys",
      "list_contact_attribute_values",
      "list_segments",
      "list_action_classes",
      "get_contact",
      "create_contact",
      "update_contact",
      "bulk_upsert_contacts",
      "get_contact_attribute_key",
      "create_contact_attribute_key",
      "update_contact_attribute_key",
      "get_segment",
      "create_segment",
      "update_segment",
      "list_member_attribute_keys",
      "list_member_attributes",
      "list_contact_directories",
      "get_contact_directory",
      "create_contact_directory",
      "update_contact_directory",
      "archive_contact_directory",
      "restore_contact_directory",
      "list_contact_directory_targeted_surveys",
      "link_workspace_to_contact_directory",
      "unlink_workspace_from_contact_directory",
      "get_team_dashboard_limits",
      "get_dashboard_viewer_access",
    ]);
    const topicTools = message.result.tools.filter((tool) => tool.name.includes("topic"));
    expect(topicTools).toHaveLength(14);
    for (const tool of topicTools) {
      for (const property of Object.values(tool.inputSchema.properties)) {
        expect(property, tool.name).toHaveProperty("description", expect.any(String));
      }
    }
    const tools = new Map(message.result.tools.map((tool) => [tool.name, tool]));
    expect(Object.keys(tools.get("create_survey")?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining([
        "workspaceId",
        "name",
        "type",
        "status",
        "defaultLanguage",
        "metadata",
        "languages",
        "welcomeCard",
        "blocks",
        "endings",
        "hiddenFields",
        "variables",
      ])
    );
    expect(Object.keys(tools.get("validate_survey")?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["operation", "surveyId", "data"])
    );
    expect(Object.keys(tools.get("patch_survey")?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["surveyId", "data"])
    );
    expect(message.result.tools.find((tool) => tool.name === "list_surveys")).toMatchObject({
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    expect(message.result.tools.find((tool) => tool.name === "patch_survey")).toMatchObject({
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    });
    expect(message.result.tools.find((tool) => tool.name === "get_survey_visibility")).toMatchObject({
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    expect(message.result.tools.find((tool) => tool.name === "set_survey_visibility")).toMatchObject({
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    });
    expect(message.result.tools.find((tool) => tool.name === "archive_survey")).toMatchObject({
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    });
    expect(message.result.tools.find((tool) => tool.name === "restore_survey")).toMatchObject({
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
  });
});
