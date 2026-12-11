import { describe, expect, test } from "vitest";
import {
  findMismatchedPermissionRelations,
  getManagedResourceTypes,
  getOrganizationScopedResourceTypes,
  isUnprojectedResourceType,
  summarizeObservation,
  toSourceRef,
} from "./backfill-diff";
import type { TAuthzedRelationship } from "./client";

const tuple = (
  resourceType: string,
  resourceId: string,
  relation: string,
  subjectType: string,
  subjectId: string,
  subjectRelation?: string
): TAuthzedRelationship => ({
  relation,
  resource: { objectId: resourceId, objectType: resourceType },
  subject: {
    objectId: subjectId,
    objectType: subjectType,
    ...(subjectRelation ? { relation: subjectRelation } : {}),
  },
});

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

describe("summarizeObservation", () => {
  test("collects the source records an observation implies", () => {
    const summary = summarizeObservation([
      tuple("organization", "org-1", "owner", "user", "user-1"),
      tuple("team", "team-1", "organization", "organization", "org-1"),
      tuple("workspace", "ws-1", "reader", "api_key", "key-1"),
    ]);

    expect(summary.sourceRefs).toHaveLength(3);
    expect(summary.sourceRefs).toEqual(
      expect.arrayContaining([
        { kind: "membership", organizationId: "org-1", userId: "user-1" },
        { kind: "team", teamId: "team-1" },
        { apiKeyId: "key-1", kind: "apiKeyWorkspaceGrant", workspaceId: "ws-1" },
      ])
    );
    expect(summary.ignored).toBe(0);
    expect(summary.unmanaged).toEqual([]);
  });

  test("deduplicates records implied by more than one relationship", () => {
    const summary = summarizeObservation([
      tuple("api_key", "key-1", "organization", "organization", "org-1"),
      tuple("organization", "org-1", "api_key_reader", "api_key", "key-1"),
      tuple("organization", "org-1", "api_key_writer", "api_key", "key-1"),
    ]);

    // All three imply the same API key record, so it is looked up once.
    expect(summary.sourceRefs).toEqual([{ apiKeyId: "key-1", kind: "apiKey" }]);
  });

  test("counts unprojected resource types as ignored without naming a record", () => {
    const summary = summarizeObservation([tuple("response", "resp-1", "survey", "survey", "survey-1")]);

    expect(summary).toEqual({
      ignored: 1,
      managedRelationships: [],
      parentEdges: [],
      sourceRefs: [],
      unmanaged: [],
    });
  });

  test("reports unrecognized relationships without naming a record for them", () => {
    const summary = summarizeObservation([
      tuple("organization", "org-1", "superuser", "user", "user-1"),
      tuple("chart", "chart-1", "workspace", "workspace", "ws-1"),
    ]);

    // Reported so they are visible, but never reconciled: the tooling cannot know which source record,
    // if any, should own them.
    expect(summary.sourceRefs).toEqual([]);
    expect(summary.unmanaged).toEqual([
      { objectId: "chart-1", objectType: "chart", relation: "workspace" },
      { objectId: "org-1", objectType: "organization", relation: "superuser" },
    ]);
  });

  test("enriches a complete feedback directory assignment from its three graph edges", () => {
    const assignmentId = "fdwa-1";
    const summary = summarizeObservation([
      tuple("feedback_directory", "directory-1", "assignment", "feedback_directory_assignment", assignmentId),
      tuple("feedback_directory_assignment", assignmentId, "directory", "feedback_directory", "directory-1"),
      tuple("feedback_directory_assignment", assignmentId, "workspace", "workspace", "workspace-1"),
    ]);

    expect(summary.sourceRefs).toEqual([
      {
        assignmentId,
        feedbackDirectoryId: "directory-1",
        kind: "feedbackDirectoryAssignment",
        workspaceId: "workspace-1",
      },
    ]);
    expect(summary.managedRelationships).toHaveLength(3);
  });

  test("does not guess an assignment parent when conflicting graph edges are observed", () => {
    const assignmentId = "fdwa-ambiguous";
    const summary = summarizeObservation([
      tuple("feedback_directory", "directory-1", "assignment", "feedback_directory_assignment", assignmentId),
      tuple("feedback_directory_assignment", assignmentId, "directory", "feedback_directory", "directory-2"),
      tuple("feedback_directory_assignment", assignmentId, "workspace", "workspace", "workspace-1"),
    ]);

    expect(summary.sourceRefs).toEqual([
      { assignmentId, kind: "feedbackDirectoryAssignment", workspaceId: "workspace-1" },
    ]);
  });

  test("orders output deterministically so repeated runs are comparable", () => {
    const relationships = [
      tuple("workspace", "ws-2", "organization", "organization", "org-1"),
      tuple("organization", "org-1", "owner", "user", "user-2"),
      tuple("workspace", "ws-1", "organization", "organization", "org-1"),
      tuple("organization", "org-1", "owner", "user", "user-1"),
    ];

    const first = summarizeObservation(relationships);
    const second = summarizeObservation([...relationships].reverse());

    expect(first).toEqual(second);
  });

  test("returns an empty summary for an empty observation", () => {
    expect(summarizeObservation([])).toEqual({
      ignored: 0,
      managedRelationships: [],
      parentEdges: [],
      sourceRefs: [],
      unmanaged: [],
    });
  });
});

describe("findMismatchedPermissionRelations", () => {
  test("reports a stale higher workspace-team permission for an existing source pair", () => {
    const expected = [tuple("workspace", "ws-1", "reader_team", "team", "team-1", "member")];
    const observed = [tuple("workspace", "ws-1", "manager_team", "team", "team-1", "member")];

    expect(findMismatchedPermissionRelations(expected, observed)).toEqual([
      {
        expectedRelations: ["reader_team"],
        observedRelations: ["manager_team"],
        source: { kind: "workspaceTeamGrant", teamId: "team-1", workspaceId: "ws-1" },
      },
    ]);
  });

  test("compares independent API-key organization flags as a complete set", () => {
    const parent = tuple("api_key", "key-1", "organization", "organization", "org-1");
    const expected = [parent, tuple("organization", "org-1", "api_key_reader", "api_key", "key-1")];
    const observed = [
      parent,
      tuple("organization", "org-1", "api_key_reader", "api_key", "key-1"),
      tuple("organization", "org-1", "api_key_writer", "api_key", "key-1"),
    ];

    expect(findMismatchedPermissionRelations(expected, observed)).toEqual([
      {
        expectedRelations: ["api_key_reader"],
        observedRelations: ["api_key_reader", "api_key_writer"],
        source: { apiKeyId: "key-1", kind: "apiKey" },
      },
    ]);
  });

  test("compares all three feedback assignment edges as one exact relationship set", () => {
    const assignmentId = "fdwa-assignment-1";
    const expected = [
      tuple("feedback_directory", "directory-1", "assignment", "feedback_directory_assignment", assignmentId),
      tuple("feedback_directory_assignment", assignmentId, "directory", "feedback_directory", "directory-1"),
      tuple("feedback_directory_assignment", assignmentId, "workspace", "workspace", "workspace-1"),
    ];
    const observed = [
      expected[0],
      expected[1],
      tuple("feedback_directory_assignment", assignmentId, "workspace", "workspace", "workspace-2"),
    ];

    expect(findMismatchedPermissionRelations(expected, observed)).toEqual([
      {
        expectedRelations: ["assignment", "directory", "workspace"],
        observedRelations: ["assignment", "directory", "workspace"],
        source: {
          assignmentId,
          feedbackDirectoryId: "directory-1",
          kind: "feedbackDirectoryAssignment",
        },
      },
    ]);
  });

  test("leaves wholly absent sources to the missing-source classification", () => {
    expect(
      findMismatchedPermissionRelations([tuple("organization", "org-1", "member", "user", "user-1")], [])
    ).toEqual([]);
  });

  test("does not classify parent edges as permission mismatches", () => {
    expect(
      findMismatchedPermissionRelations(
        [tuple("workspace", "ws-1", "organization", "organization", "org-1")],
        [tuple("workspace", "ws-1", "organization", "organization", "org-2")]
      )
    ).toEqual([]);
  });
});

describe("survey relationships (ENG-3282)", () => {
  test("every survey relation names the survey as its source record", () => {
    const summary = summarizeObservation([
      tuple("survey", "survey-1", "workspace", "workspace", "ws-1"),
      tuple("survey", "survey-1", "shared_workspace", "workspace", "ws-1"),
      tuple("survey", "survey-1", "owner", "user", "user-1"),
      tuple("survey", "survey-1", "private_owner", "user", "user-1"),
    ]);

    expect(summary.sourceRefs).toEqual([{ kind: "survey", surveyId: "survey-1" }]);
    expect(summary.ignored).toBe(0);
    expect(summary.unmanaged).toEqual([]);
  });

  test("reports both workspace-naming edges as parent claims, so a foreign one is caught", () => {
    const summary = summarizeObservation([
      tuple("survey", "survey-1", "workspace", "workspace", "ws-1"),
      tuple("survey", "survey-1", "shared_workspace", "workspace", "ws-foreign"),
      tuple("survey", "survey-1", "owner", "user", "user-1"),
    ]);

    expect(summary.parentEdges).toEqual(
      expect.arrayContaining([
        { childId: "survey-1", childType: "survey", relation: "workspace", workspaceId: "ws-1" },
        { childId: "survey-1", childType: "survey", relation: "shared_workspace", workspaceId: "ws-foreign" },
      ])
    );
    expect(summary.parentEdges).toHaveLength(2);
  });

  test("treats a user on a workspace relation as unrecognized rather than a survey record", () => {
    const summary = summarizeObservation([tuple("survey", "survey-1", "shared_workspace", "user", "u")]);

    expect(summary.sourceRefs).toEqual([]);
    expect(summary.unmanaged).toEqual([
      { objectId: "survey-1", objectType: "survey", relation: "shared_workspace" },
    ]);
  });

  test("compares visibility edges exactly but leaves the workspace parent to the parent check", () => {
    const expected = [
      tuple("survey", "survey-1", "workspace", "workspace", "ws-1"),
      tuple("survey", "survey-1", "owner", "user", "user-1"),
      tuple("survey", "survey-1", "private_owner", "user", "user-1"),
    ];

    // The graph still says workspace-visible: a visibility change that never landed.
    expect(
      findMismatchedPermissionRelations(expected, [
        tuple("survey", "survey-1", "workspace", "workspace", "ws-other"),
        tuple("survey", "survey-1", "owner", "user", "user-1"),
        tuple("survey", "survey-1", "shared_workspace", "workspace", "ws-1"),
      ])
    ).toEqual([
      {
        expectedRelations: ["owner", "private_owner"],
        observedRelations: ["owner", "shared_workspace"],
        source: { kind: "survey", surveyId: "survey-1" },
      },
    ]);

    // Only the parent differs: not a permission mismatch.
    expect(
      findMismatchedPermissionRelations(expected, [
        tuple("survey", "survey-1", "workspace", "workspace", "ws-other"),
        tuple("survey", "survey-1", "owner", "user", "user-1"),
        tuple("survey", "survey-1", "private_owner", "user", "user-1"),
      ])
    ).toEqual([]);
  });
});

describe("dashboards, pages and team dashboard limits (ADR-0060)", () => {
  test.each([
    [
      tuple("dashboard", "dash-1", "workspace", "workspace", "ws-1"),
      { dashboardId: "dash-1", kind: "dashboard" },
    ],
    [
      tuple("dashboard", "dash-1", "selected_by_team", "team", "team-1"),
      { dashboardId: "dash-1", kind: "dashboard" },
    ],
    [
      tuple("dashboard_page", "page-1", "dashboard", "dashboard", "dash-1"),
      { kind: "dashboardPage", pageId: "page-1" },
    ],
    [
      tuple("dashboard_page", "page-1", "open_on", "dashboard", "dash-1"),
      { kind: "dashboardPage", pageId: "page-1" },
    ],
    [
      tuple("dashboard_page", "page-1", "limited_team", "team", "team-1"),
      { kind: "dashboardPage", pageId: "page-1" },
    ],
    [tuple("team", "team-1", "dashboard_limited", "team", "team-1"), { kind: "team", teamId: "team-1" }],
  ])("names the source record of %o", (relationship, expected) => {
    expect(toSourceRef(relationship)).toEqual(expected);
  });

  test.each([
    // A marker naming another team would strip that team's viewers from this one: never this team's fact.
    tuple("team", "team-1", "dashboard_limited", "team", "team-2"),
    tuple("dashboard", "dash-1", "workspace", "team", "team-1"),
    tuple("dashboard_page", "page-1", "open_on", "team", "team-1"),
    tuple("dashboard_page", "page-1", "limited_team", "dashboard", "dash-1"),
  ])("leaves %o outside the vocabulary", (relationship) => {
    expect(toSourceRef(relationship)).toBeNull();
    expect(summarizeObservation([relationship]).unmanaged).toHaveLength(1);
  });

  test("verifies a dashboard's workspace and a page's dashboard and open_on edges as parents", () => {
    const summary = summarizeObservation([
      tuple("dashboard", "dash-1", "workspace", "workspace", "ws-1"),
      tuple("dashboard", "dash-1", "selected_by_team", "team", "team-1"),
      tuple("dashboard_page", "page-1", "dashboard", "dashboard", "dash-1"),
      tuple("dashboard_page", "page-1", "open_on", "dashboard", "dash-1"),
      tuple("dashboard_page", "page-1", "limited_team", "team", "team-1"),
    ]);

    expect(summary.parentEdges).toEqual(
      expect.arrayContaining([
        { childId: "dash-1", childType: "dashboard", relation: "workspace", workspaceId: "ws-1" },
        { childId: "page-1", childType: "dashboard_page", dashboardId: "dash-1", relation: "dashboard" },
        { childId: "page-1", childType: "dashboard_page", dashboardId: "dash-1", relation: "open_on" },
      ])
    );
    expect(summary.parentEdges).toHaveLength(3);
    expect(summary.sourceRefs).toEqual([
      { dashboardId: "dash-1", kind: "dashboard" },
      { kind: "dashboardPage", pageId: "page-1" },
    ]);
  });

  // A page whose limit drifted must show up: `open_on` and `limited_team` are compared, the parent is not.
  test("reports a page still open in SpiceDB after PostgreSQL limited it", () => {
    expect(
      findMismatchedPermissionRelations(
        [
          tuple("dashboard_page", "page-1", "dashboard", "dashboard", "dash-1"),
          tuple("dashboard_page", "page-1", "limited_team", "team", "team-1"),
        ],
        [
          tuple("dashboard_page", "page-1", "dashboard", "dashboard", "dash-1"),
          tuple("dashboard_page", "page-1", "open_on", "dashboard", "dash-1"),
        ]
      )
    ).toEqual([
      {
        expectedRelations: ["limited_team"],
        observedRelations: ["open_on"],
        source: { kind: "dashboardPage", pageId: "page-1" },
      },
    ]);
  });

  // The parent check only validates edges that exist, so a lost parent must surface here.
  test("reports a limited page that lost its dashboard edge, and a dashboard that lost its workspace", () => {
    expect(
      findMismatchedPermissionRelations(
        [
          tuple("dashboard", "dash-1", "workspace", "workspace", "ws-1"),
          tuple("dashboard", "dash-1", "selected_by_team", "team", "team-1"),
          tuple("dashboard_page", "page-1", "dashboard", "dashboard", "dash-1"),
          tuple("dashboard_page", "page-1", "limited_team", "team", "team-1"),
        ],
        [
          tuple("dashboard", "dash-1", "selected_by_team", "team", "team-1"),
          tuple("dashboard_page", "page-1", "limited_team", "team", "team-1"),
        ]
      )
    ).toEqual([
      {
        expectedRelations: ["selected_by_team", "workspace"],
        observedRelations: ["selected_by_team"],
        source: { dashboardId: "dash-1", kind: "dashboard" },
      },
      {
        expectedRelations: ["dashboard", "limited_team"],
        observedRelations: ["limited_team"],
        source: { kind: "dashboardPage", pageId: "page-1" },
      },
    ]);
  });

  test("reports a team whose dashboard limit marker is missing", () => {
    expect(
      findMismatchedPermissionRelations(
        [
          tuple("team", "team-1", "organization", "organization", "org-1"),
          tuple("team", "team-1", "dashboard_limited", "team", "team-1"),
        ],
        [tuple("team", "team-1", "organization", "organization", "org-1")]
      )
    ).toEqual([
      {
        expectedRelations: ["dashboard_limited"],
        observedRelations: [],
        source: { kind: "team", teamId: "team-1" },
      },
    ]);
  });
});

describe("brand kits (ADR-0068)", () => {
  test.each([
    tuple("brand_kit", "kit-1", "organization", "organization", "org-1"),
    tuple("brand_kit", "kit-1", "workspace", "workspace", "ws-1"),
    tuple("brand_kit", "kit-1", "all_workspaces", "brand_kit", "kit-1"),
  ])("names the kit as the source record of %o", (relationship) => {
    expect(toSourceRef(relationship)).toEqual({ brandKitId: "kit-1", kind: "brandKit" });
  });

  test.each([
    // A marker naming another kit would make that kit's organization this kit's.
    tuple("brand_kit", "kit-1", "all_workspaces", "brand_kit", "kit-2"),
    tuple("brand_kit", "kit-1", "organization", "workspace", "ws-1"),
    tuple("brand_kit", "kit-1", "workspace", "organization", "org-1"),
  ])("leaves %o outside the vocabulary", (relationship) => {
    expect(toSourceRef(relationship)).toBeNull();
  });
});
