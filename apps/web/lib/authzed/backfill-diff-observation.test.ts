import { describe, expect, test } from "vitest";
import {
  findMismatchedPermissionRelations,
  summarizeObservation,
  tuple,
} from "./backfill-diff-test-fixtures";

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
