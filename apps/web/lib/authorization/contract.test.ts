import { describe, expect, test } from "vitest";
import { AUTHORIZATION_PERMISSION_MAP } from "./contract";

describe("current authorization vocabulary", () => {
  test("contains exactly the current resource permissions", () => {
    expect(AUTHORIZATION_PERMISSION_MAP).toEqual({
      apiKey: ["read", "manage"],
      knowledgeGraph: ["read", "manage"],
      knowledgeGraphOrganization: ["read", "create"],
      brandKit: ["manage"],
      organization: [
        "read",
        "write",
        "manage",
        "manage_billing",
        "read_access",
        "manage_access",
        "manage_api_keys",
        "read_contact_directories",
        "manage_contact_directories",
      ],
      team: ["read", "manage", "delete"],
      workspace: ["read", "write", "manage", "share", "dashboard_read"],
      survey: [
        "read",
        "write",
        "manage",
        "delete",
        "publish",
        "response_read",
        "response_export",
        "change_visibility",
      ],
      dashboard: ["read", "write", "manage_access"],
      dashboardPage: ["read"],
      feedbackDirectory: ["read", "write", "manage"],
      feedbackDirectoryAssignment: ["read", "write", "manage", "dashboard_read"],
      response: ["read", "write", "manage", "export"],
    });
  });

  test("contains 47 actions and no deferred capabilities", () => {
    const actions = Object.entries(AUTHORIZATION_PERMISSION_MAP).flatMap(([resourceType, permissions]) =>
      permissions.map((permission) => `${resourceType}.${permission}`)
    );

    expect(actions).toHaveLength(47);
    expect(actions).not.toContain("survey.share");
    expect(actions).not.toContain("dashboard.manage");
    expect(actions).not.toContain("auditLog.read");
  });
});
