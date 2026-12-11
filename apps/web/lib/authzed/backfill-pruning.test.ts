import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  AUTHZED_ERROR_CODES,
  AUTHZED_MAX_TRACKED_ORPHAN_REFS,
  AuthzedError,
  apply,
  dependencies,
  emptyPage,
  readRelationships,
  request,
  runAuthzedBackfill,
  source,
} from "./backfill-test-fixtures";

describe("pruning", () => {
  const ghostTeamRelationship = {
    relation: "organization",
    resource: { objectId: "ghost-team", objectType: "team" },
    subject: { objectId: "org-1", objectType: "organization" },
  };

  beforeEach(() => {
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [ghostTeamRelationship],
      snapshot: { token: "revision-1" },
    });
    vi.mocked(source.findMissingSourceRefs).mockResolvedValue([{ kind: "team", teamId: "ghost-team" }]);
  });

  test("reports drift without pruning by default", async () => {
    const result = await runAuthzedBackfill(request(), dependencies);

    expect(result.counters.orphaned).toBe(1);
    expect(result.counters.pruned).toBe(0);
    expect(result.status).toBe("drifted");
    expect(result.orphans).toEqual([{ kind: "team", teamId: "ghost-team" }]);
    // The write half still runs, but the orphan is not handed to it.
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ teamIds: expect.arrayContaining(["ghost-team"]) })
    );
  });

  test("feeds the orphan to a reconciler as a target when pruning", async () => {
    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    expect(result.counters.pruned).toBe(1);
    expect(result.status).toBe("reconciled");
    // Handed over as a target, never as a delete instruction: the reconciler re-reads PostgreSQL and
    // decides, so a team recreated in the meantime is written rather than deleted.
    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ teamIds: ["ghost-team"] })
    );
  });

  test("prunes nothing for a unit whose orphan count exceeds the cap", async () => {
    vi.mocked(source.findMissingSourceRefs).mockResolvedValue([
      { kind: "team", teamId: "ghost-1" },
      { kind: "team", teamId: "ghost-2" },
    ]);

    const result = await runAuthzedBackfill(request({ maxPrune: 1, prune: true }), dependencies);

    // A large orphan count is a symptom, not a big cleanup job. Aborting before the first delete keeps
    // a misdirected run a loud report instead of a partly-destroyed graph.
    expect(result.counters.pruned).toBe(0);
    expect(result.counters.skipped).toBe(1);
    expect(result.status).toBe("drifted");
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ teamIds: expect.arrayContaining(["ghost-1"]) })
    );
  });

  test("marks the report incomplete when an observation is abandoned", async () => {
    readRelationships.mockRejectedValue(
      new AuthzedError({
        attempts: 1,
        code: AUTHZED_ERROR_CODES.FAILED_PRECONDITION,
        operation: "read_relationships",
        retryable: false,
      })
    );

    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    // Fewer relationships observed means fewer orphans found, so the result must not read as complete.
    expect(result.truncated).toBe(true);
    expect(result.counters.pruned).toBe(0);
    expect(result.counters.failed).toBe(1);
    expect(result.failures[0]).toMatchObject({ code: AUTHZED_ERROR_CODES.FAILED_PRECONDITION });
  });

  test("propagates a source-read failure instead of treating records as absent", async () => {
    vi.mocked(source.findMissingSourceRefs).mockRejectedValue(new Error("connection pool exhausted"));

    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    expect(result.counters.pruned).toBe(0);
    expect(result.counters.orphaned).toBe(0);
    expect(result.counters.failed).toBe(1);
    expect(result.truncated).toBe(true);
  });
});

describe("full-scope orphan sweep", () => {
  const ghostWorkspace = {
    relation: "organization",
    resource: { objectId: "ghost-ws", objectType: "workspace" },
    subject: { objectId: "gone-org", objectType: "organization" },
  };

  beforeEach(() => {
    vi.mocked(source.readOrganizationIdPage).mockResolvedValueOnce([]).mockResolvedValue([]);
    // The sweep reads one resource type at a time, so the fixture has to answer per type — the ghost
    // workspace exists on `workspace` and nowhere else.
    readRelationships.mockImplementation(({ filter }) =>
      Promise.resolve(
        filter.resourceType === "workspace"
          ? { cursor: null, relationships: [ghostWorkspace], snapshot: { token: "revision-1" } }
          : emptyPage
      )
    );
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) =>
      Promise.resolve(refs.length > 0 ? [{ kind: "workspace", workspaceId: "ghost-ws" }] : [])
    );
  });

  test("finds a resource unreachable from any organization and reports it", async () => {
    // A workspace whose organization is also gone cannot be reached by enumerating organizations, which
    // is the whole reason the full sweep filters by resource type instead.
    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.counters.orphaned).toBe(1);
    expect(result.counters.pruned).toBe(0);
    expect(result.orphanScope).toBe("all");
    expect(result.status).toBe("drifted");
  });

  test("hands the orphan to a reconciler as a target when pruning", async () => {
    const result = await runAuthzedBackfill(request({ prune: true, scope: { kind: "all" } }), dependencies);

    expect(result.counters.pruned).toBe(1);
    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceIds: ["ghost-ws"] })
    );
    expect(result.status).toBe("reconciled");
  });

  test("prunes every orphan inside the budget, even past the 100-entry reporting cap", async () => {
    // The reported lists cap at 100 so a broken instance cannot emit a huge line; the prune budget is
    // 500. Conflating the two would silently prune only the first 100 of a run well inside its budget
    // and report that as a success.
    const ghosts = Array.from({ length: 150 }, (_unused, index) => ({
      kind: "workspace" as const,
      workspaceId: `ghost-${index}`,
    }));
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) =>
      Promise.resolve(refs.length > 0 ? ghosts : [])
    );

    const result = await runAuthzedBackfill(
      request({ maxPrune: 500, prune: true, scope: { kind: "all" } }),
      dependencies
    );

    expect(result.counters.orphaned).toBe(150);
    expect(result.counters.pruned).toBe(150);
    expect(result.counters.skipped).toBe(0);
    // Reported lists stay capped while the counters carry the true totals.
    expect(result.orphans).toHaveLength(100);
    expect(result.status).toBe("reconciled");
  });

  test("prunes nothing at all when a later page pushes the total past the cap", async () => {
    // The cap is an abort-before-delete guard, so it has to be decided against the *whole* sweep. Enforced
    // per page it would delete every page that fit and stop at the one that did not — so a run aimed at
    // the wrong database would revoke a cap's worth of live access instead of revoking none.
    const secondGhost = {
      relation: "organization",
      resource: { objectId: "ghost-ws-2", objectType: "workspace" },
      subject: { objectId: "gone-org", objectType: "organization" },
    };
    readRelationships.mockImplementation(({ cursor, filter }) =>
      Promise.resolve(
        filter.resourceType !== "workspace"
          ? emptyPage
          : cursor === undefined
            ? {
                cursor: { token: "page-2" },
                relationships: [ghostWorkspace],
                snapshot: { token: "revision-1" },
              }
            : { cursor: null, relationships: [secondGhost], snapshot: { token: "revision-1" } }
      )
    );
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) => Promise.resolve(refs));

    const result = await runAuthzedBackfill(
      request({ maxPrune: 1, prune: true, scope: { kind: "all" } }),
      dependencies
    );

    // Both counted — the total is the diagnostic, and it is what says how far off the run is.
    expect(result.counters.orphaned).toBe(2);
    // The first page fit the budget of one. It is still not deleted.
    expect(result.counters.pruned).toBe(0);
    expect(result.counters.skipped).toBe(1);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalledWith(
      expect.objectContaining({ workspaceIds: expect.arrayContaining(["ghost-ws"]) })
    );
    expect(result.status).toBe("drifted");
  });

  test("reports truncated rather than growing the dedupe set without bound", async () => {
    // The dedupe set is the one structure in a streaming sweep that grows with the store. Past its
    // bound the sweep keeps counting and says so, instead of holding a key for every record on the
    // heap — and a run this far past the prune cap deletes nothing on the strength of it anyway.
    const ghosts = Array.from({ length: AUTHZED_MAX_TRACKED_ORPHAN_REFS + 1 }, (_unused, index) => ({
      kind: "workspace" as const,
      workspaceId: `ghost-${index}`,
    }));
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) =>
      Promise.resolve(refs.length > 0 ? ghosts : [])
    );

    const result = await runAuthzedBackfill(request({ prune: true, scope: { kind: "all" } }), dependencies);

    expect(result.counters.orphaned).toBe(AUTHZED_MAX_TRACKED_ORPHAN_REFS + 1);
    expect(result.truncated).toBe(true);
    // Far past the cap, so nothing is deleted and the run degrades into a report.
    expect(result.counters.pruned).toBe(0);
    expect(result.counters.skipped).toBe(1);
    expect(result.status).toBe("drifted");
  });

  test("counts a record implied by two pages once", async () => {
    // SpiceDB returns alternate relations on one resource grouped by relation rather than adjacently, so
    // the tuples implying a single record straddle a page boundary in any tenant larger than a page.
    // Counting it twice would inflate the total that the cap is compared against.
    readRelationships.mockImplementation(({ cursor, filter }) =>
      Promise.resolve(
        filter.resourceType !== "workspace"
          ? emptyPage
          : cursor === undefined
            ? {
                cursor: { token: "page-2" },
                relationships: [ghostWorkspace],
                snapshot: { token: "revision-1" },
              }
            : { cursor: null, relationships: [ghostWorkspace], snapshot: { token: "revision-1" } }
      )
    );

    const result = await runAuthzedBackfill(
      request({ maxPrune: 1, prune: true, scope: { kind: "all" } }),
      dependencies
    );

    expect(result.counters.orphaned).toBe(1);
    expect(result.orphans).toEqual([{ kind: "workspace", workspaceId: "ghost-ws" }]);
    // Deduplicated to one, so it fits the budget of one and is pruned rather than skipped.
    expect(result.counters.pruned).toBe(1);
    expect(result.counters.skipped).toBe(0);
  });

  test("prunes nothing when the sweep's orphan count exceeds the cap", async () => {
    vi.mocked(source.findMissingSourceRefs).mockResolvedValue([
      { kind: "workspace", workspaceId: "ghost-1" },
      { kind: "workspace", workspaceId: "ghost-2" },
    ]);

    const result = await runAuthzedBackfill(
      request({ maxPrune: 1, prune: true, scope: { kind: "all" } }),
      dependencies
    );

    expect(result.counters.pruned).toBe(0);
    expect(result.counters.skipped).toBe(1);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalled();
  });

  test("records a prune failure against no organization, since the resource has none", async () => {
    apply.reconcileTeamWorkspace.mockResolvedValue({
      attempts: 3,
      code: AUTHZED_ERROR_CODES.UNAVAILABLE,
      retryable: true,
      status: "failed",
    });

    const result = await runAuthzedBackfill(request({ prune: true, scope: { kind: "all" } }), dependencies);

    expect(result.counters.pruned).toBe(0);
    expect(result.failures[0]).toEqual({
      attempts: 3,
      code: AUTHZED_ERROR_CODES.UNAVAILABLE,
      organizationId: "",
      retryable: true,
    });
    expect(result.status).toBe("failed");
  });

  test("marks the report truncated when the sweep itself fails", async () => {
    readRelationships.mockRejectedValue(
      new AuthzedError({
        attempts: 0,
        code: AUTHZED_ERROR_CODES.LIMIT_EXCEEDED,
        operation: "read_all_relationships",
        retryable: false,
      })
    );

    const result = await runAuthzedBackfill(request({ prune: true, scope: { kind: "all" } }), dependencies);

    expect(result.truncated).toBe(true);
    expect(result.counters.pruned).toBe(0);
    expect(result.failures[0]).toMatchObject({ code: AUTHZED_ERROR_CODES.LIMIT_EXCEEDED });
    expect(result.status).toBe("failed");
  });
});
