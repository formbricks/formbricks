import { describe, expect, test } from "vitest";
import {
  findMismatchedPermissionRelations,
  summarizeObservation,
  toSourceRef,
  tuple,
} from "./backfill-diff-test-fixtures";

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

  test("every collaborator relation names the survey, and a team's object names its workspace", () => {
    const summary = summarizeObservation([
      tuple("survey", "survey-1", "reader_team", "workspace_team", "ws-1/team-1"),
      tuple("survey", "survey-1", "writer_team", "workspace_team", "ws-foreign/team-2"),
      tuple("survey", "survey-1", "reader_user", "user", "user-1"),
      tuple("survey", "survey-1", "writer_user", "user", "user-2"),
    ]);

    expect(summary.unmanaged).toEqual([]);
    expect(summary.sourceRefs).toEqual([{ kind: "survey", surveyId: "survey-1" }]);
    expect(summary.parentEdges).toEqual([
      { childId: "survey-1", childType: "survey", relation: "reader_team", workspaceId: "ws-1" },
      { childId: "survey-1", childType: "survey", relation: "writer_team", workspaceId: "ws-foreign" },
    ]);
  });

  test("reads a workspace_team object as its grant, and never one that holds another team", () => {
    const own = tuple("workspace_team", "ws-1/team-1", "writer", "team", "team-1");
    const foreign = tuple("workspace_team", "ws-1/team-1", "writer", "team", "team-2");
    const malformed = tuple("workspace_team", "ws-1", "writer", "team", "team-1");

    const summary = summarizeObservation([own, foreign, malformed]);

    expect(summary.sourceRefs).toEqual([
      { kind: "workspaceTeamGrant", teamId: "team-1", workspaceId: "ws-1" },
    ]);
    expect(summary.unmanaged).toHaveLength(2);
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
