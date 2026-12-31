import { describe, expect, test } from "vitest";
import { MCP_OAUTH_SCOPES } from "@/modules/auth/lib/oauth-urls";
import {
  MCP_PERMISSIONS,
  MCP_PERMISSION_CATEGORIES,
  MCP_PERMISSION_DEPENDENCIES,
  getMcpPermissionScope,
  isMcpPermissionOfferedForAccess,
  isMcpPermissionRequirement,
} from "./permissions";

/**
 * The permission catalogue from the engineering spec (P-ENG-103, "5. Engineering spec"), written out by
 * hand so the registry is checked against the spec rather than against itself.
 */
const SPEC_CATALOGUE = {
  knowledgeGraphs: {
    name: "Knowledge Graphs",
    category: "knowledgeGraphs",
    scopeFamily: "knowledgeGraphs",
    levels: ["none", "read", "write"],
  },
  surveys: {
    name: "Surveys",
    category: "surveys",
    scopeFamily: "surveys",
    levels: ["none", "read", "write"],
  },
  creatives: {
    name: "Creatives",
    category: "surveys",
    scopeFamily: "surveys",
    levels: ["none", "read", "write"],
  },
  surveyStyling: {
    name: "Survey styling",
    category: "surveys",
    scopeFamily: "surveys",
    levels: ["none", "read", "write"],
  },
  invites: {
    name: "Invites",
    category: "surveys",
    scopeFamily: "surveys",
    levels: ["none", "read", "write"],
  },
  embeddedData: {
    name: "Embedded Data",
    category: "surveys",
    scopeFamily: "surveys",
    levels: ["none", "read", "write"],
  },
  responses: {
    name: "Responses",
    category: "responses",
    scopeFamily: "responses",
    levels: ["none", "read", "write"],
  },
  tags: { name: "Tags", category: "responses", scopeFamily: "responses", levels: ["none", "read", "write"] },
  workflows: {
    name: "Workflows",
    category: "workflows",
    scopeFamily: "workflows",
    levels: ["none", "read", "write"],
  },
  workflowRuns: {
    name: "Workflow runs",
    category: "workflows",
    scopeFamily: "workflows",
    levels: ["none", "read"],
  },
  charts: {
    name: "Charts",
    category: "dashboards",
    scopeFamily: "dashboards",
    levels: ["none", "read", "write"],
  },
  dashboards: {
    name: "Dashboards",
    category: "dashboards",
    scopeFamily: "dashboards",
    levels: ["none", "read", "write"],
  },
  feedbackRecords: {
    name: "Feedback records",
    category: "feedback",
    scopeFamily: "feedbackRecords",
    levels: ["none", "read", "write"],
  },
  feedbackDatasets: {
    name: "Feedback datasets",
    category: "feedback",
    scopeFamily: "feedbackRecords",
    levels: ["none", "read"],
  },
  contacts: {
    name: "Contacts",
    category: "audience",
    scopeFamily: "audience",
    levels: ["none", "read", "write"],
  },
  contactAttributes: {
    name: "Contact attributes",
    category: "audience",
    scopeFamily: "audience",
    levels: ["none", "read", "write"],
  },
  segments: {
    name: "Segments",
    category: "audience",
    scopeFamily: "audience",
    levels: ["none", "read", "write"],
  },
  actionClasses: {
    name: "Action classes",
    category: "audience",
    scopeFamily: "audience",
    levels: ["none", "read"],
  },
  // ENG-7479: the Organization category, read-only.
  memberAttributes: {
    name: "Member attributes",
    category: "organization",
    scopeFamily: "organization",
    levels: ["none", "read"],
  },
  accessSettings: {
    name: "Access settings",
    category: "organization",
    scopeFamily: "organization",
    levels: ["none", "read"],
  },
  // ENG-7746 (ADR 0096): the contact directories themselves, the first organization permission with a write.
  contactDirectories: {
    name: "Contact directories",
    category: "organization",
    scopeFamily: "organization",
    levels: ["none", "read", "write"],
  },
};

describe("MCP permission registry", () => {
  test("lists every category from the spec's catalogue, in the order the matrix shows them", () => {
    expect(MCP_PERMISSION_CATEGORIES).toEqual([
      "surveys",
      "responses",
      "workflows",
      "dashboards",
      "feedback",
      "audience",
      "organization",
      "knowledgeGraphs",
    ]);
  });

  test("defines every permission with its category, scope family and offered levels", () => {
    expect(MCP_PERMISSIONS).toEqual(SPEC_CATALOGUE);
  });

  test("every permission belongs to a listed category, and every category has a permission", () => {
    const used = new Set(Object.values(MCP_PERMISSIONS).map(({ category }) => category));
    expect([...used].sort()).toEqual([...MCP_PERMISSION_CATEGORIES].sort());
  });
});

describe("isMcpPermissionOfferedForAccess (ADR 0042)", () => {
  test("offers Contact directories only to grants that select whole organizations", () => {
    expect(isMcpPermissionOfferedForAccess("contactDirectories", "all")).toBe(true);
    expect(isMcpPermissionOfferedForAccess("contactDirectories", "organizations")).toBe(true);
    expect(isMcpPermissionOfferedForAccess("contactDirectories", "workspaces")).toBe(false);
  });

  test("offers Knowledge Graphs only to grants that select whole organizations", () => {
    expect(isMcpPermissionOfferedForAccess("knowledgeGraphs", "all")).toBe(true);
    expect(isMcpPermissionOfferedForAccess("knowledgeGraphs", "organizations")).toBe(true);
    expect(isMcpPermissionOfferedForAccess("knowledgeGraphs", "workspaces")).toBe(false);
  });

  test("offers every other permission whatever the grant selects", () => {
    for (const permission of Object.keys(MCP_PERMISSIONS)) {
      if (permission === "contactDirectories" || permission === "knowledgeGraphs") continue;
      expect(
        isMcpPermissionOfferedForAccess(permission as keyof typeof MCP_PERMISSIONS, "workspaces"),
        permission
      ).toBe(true);
    }
  });
});

describe("MCP_PERMISSION_DEPENDENCIES", () => {
  test("names, for each permission, other registered permissions at levels they offer", () => {
    for (const [permission, requirements] of Object.entries(MCP_PERMISSION_DEPENDENCIES)) {
      expect(Object.hasOwn(MCP_PERMISSIONS, permission)).toBe(true);
      for (const requirement of requirements ?? []) {
        expect(isMcpPermissionRequirement(requirement)).toBe(true);
        expect(requirement.permission).not.toBe(permission);
      }
    }
  });

  test("Charts needs Feedback records: Read", () => {
    expect(MCP_PERMISSION_DEPENDENCIES.charts).toEqual([{ permission: "feedbackRecords", level: "read" }]);
  });

  test("Dashboards needs Charts: Read, which its reads and writes that return widgets declare", () => {
    expect(MCP_PERMISSION_DEPENDENCIES.dashboards).toEqual([{ permission: "charts", level: "read" }]);
  });
});

describe("getMcpPermissionScope", () => {
  test("maps a permission at Read to its scope family's read scope", () => {
    expect(getMcpPermissionScope({ permission: "creatives", level: "read" })).toBe("surveys:read");
    expect(getMcpPermissionScope({ permission: "feedbackDatasets", level: "read" })).toBe(
      "feedbackRecords:read"
    );
  });

  test("maps a permission at Write to its scope family's write scope", () => {
    expect(getMcpPermissionScope({ permission: "charts", level: "write" })).toBe("dashboards:write");
    expect(getMcpPermissionScope({ permission: "tags", level: "write" })).toBe("responses:write");
  });

  test("maps Member attributes to organization:read (ENG-7479)", () => {
    expect(getMcpPermissionScope({ permission: "memberAttributes", level: "read" })).toBe(
      "organization:read"
    );
  });

  test("maps an Audience permission to audience:read (ENG-7151)", () => {
    expect(getMcpPermissionScope({ permission: "contacts", level: "read" })).toBe("audience:read");
    expect(getMcpPermissionScope({ permission: "actionClasses", level: "read" })).toBe("audience:read");
  });

  // A level whose scope no client can be granted would make that level unreachable for every OAuth token.
  test("every level a permission offers maps to a scope an OAuth client can be granted", () => {
    const grantable = new Set<string>(MCP_OAUTH_SCOPES);
    const unreachable = Object.entries(MCP_PERMISSIONS).flatMap(([permission, { levels }]) =>
      levels
        .filter((level) => level !== "none")
        .map((level) =>
          getMcpPermissionScope({ permission, level } as Parameters<typeof getMcpPermissionScope>[0])
        )
        .filter((scope) => !grantable.has(scope))
    );
    expect(unreachable).toEqual([]);
  });
});

describe("isMcpPermissionRequirement", () => {
  test("accepts a known permission at a level it offers", () => {
    expect(isMcpPermissionRequirement({ permission: "surveys", level: "write" })).toBe(true);
    expect(isMcpPermissionRequirement({ permission: "workflowRuns", level: "read" })).toBe(true);
  });

  test("refuses No access, which gates on nothing", () => {
    expect(isMcpPermissionRequirement({ permission: "surveys", level: "none" })).toBe(false);
  });

  test("refuses a level the permission does not offer", () => {
    expect(isMcpPermissionRequirement({ permission: "workflowRuns", level: "write" })).toBe(false);
    expect(isMcpPermissionRequirement({ permission: "actionClasses", level: "write" })).toBe(false);
  });

  test("refuses an unknown permission or level", () => {
    expect(isMcpPermissionRequirement({ permission: "everything", level: "read" })).toBe(false);
    expect(isMcpPermissionRequirement({ permission: "surveys", level: "manage" })).toBe(false);
    // Inherited object keys are not permissions.
    expect(isMcpPermissionRequirement({ permission: "toString", level: "read" })).toBe(false);
    expect(isMcpPermissionRequirement(null)).toBe(false);
  });
});
