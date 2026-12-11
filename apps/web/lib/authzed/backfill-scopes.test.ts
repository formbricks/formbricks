import { describe, expect, test, vi } from "vitest";
import {
  AUTHZED_ERROR_CODES,
  AUTHZED_MAX_RELATIONSHIP_READS,
  PROJECTED,
  apply,
  dependencies,
  emptySource,
  readRelationships,
  request,
  runAuthzedBackfill,
  source,
} from "./backfill-test-fixtures";

describe("scope and observation completeness", () => {
  test("single-organization scope observes only resources PostgreSQL still knows about", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      apiKeyIds: ["key-1"],
      teamIds: ["team-1"],
      workspaceIds: ["ws-1"],
    });

    const result = await runAuthzedBackfill(request(), dependencies);

    // A resource whose row is already gone is unreachable from its organization, so this scope must not
    // claim completeness.
    expect(result.orphanScope).toBe("known_resources");
    // The trailing organization read is the closing freshness capture, not an observation.
    expect(readRelationships.mock.calls.map(([query]) => query.filter)).toEqual([
      { resourceId: "org-1", resourceType: "organization" },
      { resourceId: "team-1", resourceType: "team" },
      { resourceId: "ws-1", resourceType: "workspace" },
      { resourceId: "key-1", resourceType: "api_key" },
      { resourceType: "knowledge_graph", subject: { objectType: "api_key", objectId: "key-1" } },
      { resourceType: "knowledge_graph_organization", subject: { objectType: "api_key", objectId: "key-1" } },
      { resourceType: "organization" },
    ]);
  });

  test("full scope sweeps every managed resource type and claims completeness", async () => {
    vi.mocked(source.readOrganizationIdPage).mockResolvedValueOnce(["org-1"]).mockResolvedValueOnce([]);

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.orphanScope).toBe("all");
    expect(readRelationships.mock.calls.map(([query]) => query.filter)).toEqual([
      { resourceType: "api_key" },
      { resourceType: "brand_kit" },
      { resourceType: "dashboard" },
      { resourceType: "dashboard_page" },
      { resourceType: "feedback_directory" },
      { resourceType: "feedback_directory_assignment" },
      { resourceType: "knowledge_graph" },
      { resourceType: "knowledge_graph_organization" },
      { resourceType: "organization" },
      { resourceType: "team" },
      { resourceType: "workspace" },
      // The closing freshness capture, which wants one relationship rather than a page.
      { resourceType: "organization" },
    ]);
    expect(
      readRelationships.mock.calls
        .slice(0, -1)
        .every(([query]) => query.limit === AUTHZED_MAX_RELATIONSHIP_READS)
    ).toBe(true);
  });

  test("reports a revision captured after the run's own writes", async () => {
    // The point of the field: shadow evaluation uses it as an `at_least_as_fresh` floor, so a revision
    // read *before* the writes would be the exact opposite of a floor. Ordering is what is asserted here.
    vi.mocked(source.readOrganizationSource).mockResolvedValue({ ...emptySource, teamIds: ["team-1"] });
    let written = false;
    apply.reconcileTeamWorkspace.mockImplementation(async () => {
      written = true;
      return PROJECTED;
    });
    readRelationships.mockImplementation(() =>
      Promise.resolve({
        cursor: null,
        relationships: [],
        snapshot: { token: written ? "after-writes" : "before-writes" },
      })
    );

    const result = await runAuthzedBackfill(request(), dependencies);

    expect(result.completedAtSnapshot).toBe("after-writes");
  });

  test("reports no revision for a dry run, which wrote nothing to be fresh relative to", async () => {
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [],
      snapshot: { token: "revision-42" },
    });

    const result = await runAuthzedBackfill(request({ mode: "dry_run" }), dependencies);

    expect(result.completedAtSnapshot).toBeNull();
  });

  test("reports no revision rather than a stale one when the closing read fails", async () => {
    // No teams or workspaces, so the observation is a single organization read and the second call is the
    // closing capture — which is the one that has to fail for this to test what it claims.
    readRelationships
      .mockResolvedValueOnce({ cursor: null, relationships: [], snapshot: { token: "observed" } })
      .mockRejectedValue(new Error("connection reset"));

    const result = await runAuthzedBackfill(request(), dependencies);

    // A floor that might pre-date the writes is worse than no floor at all.
    expect(result.completedAtSnapshot).toBeNull();
    expect(result.counters.reconciled).toBe(1);
  });

  test("counts deliberately unprojected relationships as ignored, never orphaned", async () => {
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [
        {
          relation: "survey",
          resource: { objectId: "response-1", objectType: "response" },
          subject: { objectId: "survey-1", objectType: "survey" },
        },
      ],
      snapshot: { token: "revision-1" },
    });

    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    expect(result.counters.ignored).toBe(1);
    expect(result.counters.orphaned).toBe(0);
    expect(result.counters.pruned).toBe(0);
  });

  test("reports unrecognized relationships without reconciling them", async () => {
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [
        {
          relation: "superuser",
          resource: { objectId: "org-1", objectType: "organization" },
          subject: { objectId: "user-1", objectType: "user" },
        },
      ],
      snapshot: { token: "revision-1" },
    });

    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    expect(result.unmanaged).toEqual([
      { objectId: "org-1", objectType: "organization", relation: "superuser" },
    ]);
    expect(result.counters.pruned).toBe(0);
  });

  test("reports a cross-organization workspace-team grant without acting on it", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      invalidWorkspaceTeamGrants: [{ teamId: "foreign-team", workspaceId: "ws-1" }],
    });

    const result = await runAuthzedBackfill(request(), dependencies);

    expect(result.counters.invalid).toBe(1);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ workspaceTeamGrants: expect.arrayContaining([expect.anything()]) })
    );
  });
});

describe("workspace scope", () => {
  const missingWorkspace = (): void => {
    vi.mocked(source.readWorkspaceSource).mockResolvedValue({
      apiKeyWorkspaceGrants: [],
      dashboardIds: [],
      dashboardPageIds: [],
      expectedRelationships: [],
      feedbackDirectoryAssignments: [],
      invalidApiKeyWorkspaceGrants: [],
      invalidFeedbackDirectoryAssignments: [],
      invalidWorkspaceTeamGrants: [],
      mcpGrantSelections: [],
      organizationId: null,
      surveyIds: [],
      workspaceExists: false,
      workspaceTeamGrants: [],
    });
  };

  test("does not remove a missing workspace's relationships without permission to prune", async () => {
    // Naming a workspace with no row is what removes *every* relationship on it — team grants and
    // API-key grants included. That is a prune, so it needs the prune flags rather than happening as a
    // side effect of `--apply` on a stale ID.
    missingWorkspace();

    const result = await runAuthzedBackfill(
      request({ scope: { kind: "workspace", workspaceId: "ghost-ws" } }),
      dependencies
    );

    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ workspaceIds: ["ghost-ws"] })
    );
    expect(result.counters.pruned).toBe(0);
  });

  test("withholds the whole-workspace deletion when the orphan count exceeds the budget", async () => {
    // Naming a workspace with no row removes every relationship on it. An over-cap unit reported
    // `skipped: 1, pruned: 0` and still performed exactly that deletion, which inverts the cap.
    missingWorkspace();
    vi.mocked(source.findMissingSourceRefs).mockResolvedValue([
      { kind: "workspaceTeamGrant", teamId: "team-1", workspaceId: "ghost-ws" },
      { kind: "workspaceTeamGrant", teamId: "team-2", workspaceId: "ghost-ws" },
    ]);

    const result = await runAuthzedBackfill(
      request({ maxPrune: 1, prune: true, scope: { kind: "workspace", workspaceId: "ghost-ws" } }),
      dependencies
    );

    expect(result.counters.skipped).toBe(1);
    expect(result.counters.pruned).toBe(0);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ workspaceIds: ["ghost-ws"] })
    );
  });

  test("removes a missing workspace's relationships when pruning is permitted", async () => {
    missingWorkspace();

    await runAuthzedBackfill(
      request({ prune: true, scope: { kind: "workspace", workspaceId: "ghost-ws" } }),
      dependencies
    );

    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceIds: ["ghost-ws"] })
    );
  });

  test("withholds a grant whose principal is gone, since deleting it would reach other tenants", async () => {
    // A grant ref implies its team, and a team with no PostgreSQL row makes the reconciler delete that
    // team's grants on *every* workspace — outside this scope and outside its budget.
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) =>
      Promise.resolve(refs.filter((ref) => ref.kind === "workspaceTeamGrant" || ref.kind === "team"))
    );
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [
        {
          relation: "reader_team",
          resource: { objectId: "ws-1", objectType: "workspace" },
          subject: { objectId: "ghost-team", objectType: "team", relation: "member" },
        },
      ],
      snapshot: { token: "revision-1" },
    });

    const result = await runAuthzedBackfill(
      request({ prune: true, scope: { kind: "workspace", workspaceId: "ws-1" } }),
      dependencies
    );

    // Counted, so the run stays drifted and tells the operator a wider scope is needed…
    expect(result.counters.orphaned).toBe(1);
    // …but never handed over, because the delete would not stay inside this workspace.
    expect(result.counters.pruned).toBe(0);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceTeamGrants: [{ teamId: "ghost-team", workspaceId: "ws-1" }],
      })
    );
    expect(result.status).toBe("drifted");
  });

  test("still projects the parent edge of a workspace that exists", async () => {
    // The same target list drives the write when the row is present, so gating it on pruning must not
    // stop an existing workspace's own parent edge from being projected.
    await runAuthzedBackfill(request({ scope: { kind: "workspace", workspaceId: "ws-1" } }), dependencies);

    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceIds: ["ws-1"] })
    );
  });

  test("attributes a failure to the owning organization rather than to no tenant", async () => {
    apply.reconcileTeamWorkspace.mockResolvedValue({
      attempts: 1,
      code: AUTHZED_ERROR_CODES.UNAVAILABLE,
      retryable: true,
      status: "failed",
    });

    const result = await runAuthzedBackfill(
      request({ scope: { kind: "workspace", workspaceId: "ws-1" } }),
      dependencies
    );

    // The empty string is the sweep's marker for an orphan with no organization left, so a workspace that
    // still has a row must not report it.
    expect(result.failures).toEqual([
      { attempts: 1, code: AUTHZED_ERROR_CODES.UNAVAILABLE, organizationId: "org-1", retryable: true },
    ]);
  });
});
