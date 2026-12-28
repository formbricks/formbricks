import { describe, expect, test } from "vitest";
import {
  findMismatchedPermissionRelations,
  getManagedResourceTypes,
  getOrganizationScopedResourceTypes,
  isUnprojectedResourceType,
  summarizeObservation,
  toSourceRef,
  tuple,
} from "./backfill-diff-test-fixtures";

describe("MCP grant selections (ENG-7153)", () => {
  test.each(["organization", "workspace"] as const)(
    "maps %s#mcp_grant@mcp_grant to the grant's selection row",
    (resourceType) => {
      expect(toSourceRef(tuple(resourceType, "res-1", "mcp_grant", "mcp_grant", "grant-1"))).toEqual({
        grantId: "grant-1",
        kind: "mcpGrantSelection",
        resourceId: "res-1",
        resourceType,
      });
    }
  );

  test("leaves a grant relation with another subject unrecognized", () => {
    expect(toSourceRef(tuple("workspace", "ws-1", "mcp_grant", "user", "user-1"))).toBeNull();
  });

  test("reports a selection whose row changed as a mismatch, not as clean", () => {
    const expected = [tuple("workspace", "ws-1", "mcp_grant", "mcp_grant", "grant-1")];
    expect(findMismatchedPermissionRelations(expected, expected)).toEqual([]);
    expect(summarizeObservation(expected).unmanaged).toEqual([]);
  });
});

describe("toSourceRef", () => {
  test.each(["owner", "manager", "member", "billing"])(
    "maps organization#%s@user to the membership row",
    (relation) => {
      expect(toSourceRef(tuple("organization", "org-1", relation, "user", "user-1"))).toEqual({
        kind: "membership",
        organizationId: "org-1",
        userId: "user-1",
      });
    }
  );

  test.each([
    "api_key_reader",
    "api_key_writer",
    "api_key_contact_directory_reader",
    "api_key_contact_directory_writer",
  ])("maps organization#%s@api_key to the API key, since the flags live on the key's record", (relation) => {
    expect(toSourceRef(tuple("organization", "org-1", relation, "api_key", "key-1"))).toEqual({
      apiKeyId: "key-1",
      kind: "apiKey",
    });
  });

  test("maps team#organization to the team row", () => {
    expect(toSourceRef(tuple("team", "team-1", "organization", "organization", "org-1"))).toEqual({
      kind: "team",
      teamId: "team-1",
    });
  });

  test.each(["admin", "contributor"])("maps team#%s@user to the team membership row", (relation) => {
    expect(toSourceRef(tuple("team", "team-1", relation, "user", "user-1"))).toEqual({
      kind: "teamMembership",
      teamId: "team-1",
      userId: "user-1",
    });
  });

  test("maps workspace#organization to the workspace row", () => {
    expect(toSourceRef(tuple("workspace", "ws-1", "organization", "organization", "org-1"))).toEqual({
      kind: "workspace",
      workspaceId: "ws-1",
    });
  });

  test.each(["reader_team", "writer_team", "manager_team"])(
    "maps workspace#%s@team#member to the workspace-team grant",
    (relation) => {
      expect(toSourceRef(tuple("workspace", "ws-1", relation, "team", "team-1", "member"))).toEqual({
        kind: "workspaceTeamGrant",
        teamId: "team-1",
        workspaceId: "ws-1",
      });
    }
  );

  test.each(["reader", "writer", "manager"])(
    "maps workspace#%s@api_key to the API-key workspace grant",
    (relation) => {
      expect(toSourceRef(tuple("workspace", "ws-1", relation, "api_key", "key-1"))).toEqual({
        apiKeyId: "key-1",
        kind: "apiKeyWorkspaceGrant",
        workspaceId: "ws-1",
      });
    }
  );

  test("maps api_key#organization to the API key row", () => {
    expect(toSourceRef(tuple("api_key", "key-1", "organization", "organization", "org-1"))).toEqual({
      apiKeyId: "key-1",
      kind: "apiKey",
    });
  });

  test("maps feedback directory parents and all assignment edges", () => {
    expect(
      toSourceRef(tuple("feedback_directory", "directory-1", "organization", "organization", "org-1"))
    ).toEqual({ feedbackDirectoryId: "directory-1", kind: "feedbackDirectory" });

    expect(
      toSourceRef(
        tuple("feedback_directory", "directory-1", "assignment", "feedback_directory_assignment", "fdwa-1")
      )
    ).toEqual({
      assignmentId: "fdwa-1",
      feedbackDirectoryId: "directory-1",
      kind: "feedbackDirectoryAssignment",
    });
    expect(
      toSourceRef(
        tuple("feedback_directory_assignment", "fdwa-1", "directory", "feedback_directory", "directory-1")
      )
    ).toEqual({
      assignmentId: "fdwa-1",
      feedbackDirectoryId: "directory-1",
      kind: "feedbackDirectoryAssignment",
    });
    expect(
      toSourceRef(tuple("feedback_directory_assignment", "fdwa-1", "workspace", "workspace", "workspace-1"))
    ).toEqual({
      assignmentId: "fdwa-1",
      kind: "feedbackDirectoryAssignment",
      workspaceId: "workspace-1",
    });
  });

  test("distinguishes an api-key workspace grant from a team workspace grant", () => {
    // The relations differ only by suffix and the subject type, and confusing them would name the
    // wrong source record — so a present grant would look absent, and pruning would revoke it.
    expect(toSourceRef(tuple("workspace", "ws-1", "manager", "api_key", "key-1"))).toEqual({
      apiKeyId: "key-1",
      kind: "apiKeyWorkspaceGrant",
      workspaceId: "ws-1",
    });
    expect(toSourceRef(tuple("workspace", "ws-1", "manager_team", "team", "team-1", "member"))).toEqual({
      kind: "workspaceTeamGrant",
      teamId: "team-1",
      workspaceId: "ws-1",
    });
  });

  test.each([
    ["an unknown resource type", tuple("chart", "chart-1", "workspace", "workspace", "ws-1")],
    ["an unknown relation", tuple("organization", "org-1", "superuser", "user", "user-1")],
    ["a role relation with the wrong subject type", tuple("organization", "org-1", "owner", "api_key", "k")],
    [
      "an api-key flag with the wrong subject type",
      tuple("organization", "o", "api_key_reader", "user", "u"),
    ],
    ["a team grant with the wrong subject type", tuple("workspace", "ws-1", "reader_team", "user", "u")],
    ["a workspace grant with the wrong subject type", tuple("workspace", "ws-1", "reader", "user", "u")],
    ["a parent relation with the wrong subject type", tuple("team", "team-1", "organization", "user", "u")],
    ["an api_key resource with an unexpected relation", tuple("api_key", "key-1", "reader", "user", "u")],
    [
      "a feedback directory with an unexpected relation",
      tuple("feedback_directory", "directory-1", "reader", "user", "u"),
    ],
    [
      "a feedback directory assignment with an unexpected relation",
      tuple("feedback_directory_assignment", "fdwa-1", "reader", "user", "u"),
    ],
  ])("declines to name a source record for %s", (_label, relationship) => {
    expect(toSourceRef(relationship)).toBeNull();
  });
});

describe("resource type classification", () => {
  test.each([
    "api_key",
    "dashboard",
    "dashboard_page",
    "feedback_directory",
    "feedback_directory_assignment",
    "organization",
    "survey",
    "team",
    "workspace",
  ])("treats %s as managed", (resourceType) => {
    expect(getManagedResourceTypes()).toContain(resourceType);
    expect(isUnprojectedResourceType(resourceType)).toBe(false);
  });

  test.each(["response"])("treats %s as deliberately unprojected, not managed", (resourceType) => {
    // These exist in the schema for later resource-level sharing. Pruning them would delete
    // relationships a future projector is expected to own.
    // No type may be both: managed means the sweep reads it and may prune what it finds.
    expect(isUnprojectedResourceType(resourceType)).toBe(true);
    expect(getManagedResourceTypes()).not.toContain(resourceType);
  });

  test("exposes the managed types for a resource-type sweep", () => {
    expect([...getManagedResourceTypes()].sort()).toEqual([
      "api_key",
      "brand_kit",
      "dashboard",
      "dashboard_page",
      "feedback_directory",
      "feedback_directory_assignment",
      "knowledge_graph",
      "knowledge_graph_organization",
      "organization",
      "survey",
      "team",
      "workspace",
      "workspace_team",
    ]);
  });

  // ENG-3282: the six-hourly audit runs the full-deployment scope, which must stay proportional to the
  // number of grants. Surveys are swept only by their own scope.
  test("keeps surveys out of the organization-scoped sweep", () => {
    expect(getOrganizationScopedResourceTypes()).not.toContain("survey");
    expect([...getOrganizationScopedResourceTypes(), "survey"].sort()).toEqual(
      [...getManagedResourceTypes()].sort()
    );
  });
});

describe("cross-tenant organization access", () => {
  test("distinguishes the two ownership shapes, which need different remediation", () => {
    // Both say "this key belongs to that organization", but the organization sits on opposite sides, so
    // `zed relationship delete` takes different arguments. Reporting them identically would send an
    // operator to delete a relationship that does not exist while the escalation survives.
    const summary = summarizeObservation([
      {
        relation: "organization",
        resource: { objectId: "key-1", objectType: "api_key" },
        subject: { objectId: "org-a", objectType: "organization" },
      },
      {
        relation: "api_key_writer",
        resource: { objectId: "org-a", objectType: "organization" },
        subject: { objectId: "key-1", objectType: "api_key" },
      },
    ]);

    // Deterministically ordered, so `api_key_writer` precedes `organization`.
    expect(summary.parentEdges).toEqual([
      { childId: "key-1", childType: "api_key", organizationId: "org-a", relation: "api_key_writer" },
      { childId: "key-1", childType: "api_key", organizationId: "org-a", relation: "organization" },
    ]);
  });

  test("reports an organization access grant naming a key from another organization", () => {
    // `organization:A#api_key_writer@api_key:K` implies "K belongs to A". Reduced to "does K exist?" it
    // read as sourced whenever K existed anywhere, so a cross-tenant grant survived apply and prune.
    const summary = summarizeObservation([
      {
        relation: "api_key_writer",
        resource: { objectId: "org-a", objectType: "organization" },
        subject: { objectId: "key-1", objectType: "api_key" },
      },
    ]);

    expect(summary.parentEdges).toEqual([
      { childId: "key-1", childType: "api_key", organizationId: "org-a", relation: "api_key_writer" },
    ]);
  });

  test("still names the key as a source record, so a deleted key is found too", () => {
    const summary = summarizeObservation([
      {
        relation: "api_key_reader",
        resource: { objectId: "org-a", objectType: "organization" },
        subject: { objectId: "key-1", objectType: "api_key" },
      },
    ]);

    expect(summary.sourceRefs).toEqual([{ apiKeyId: "key-1", kind: "apiKey" }]);
  });
});
