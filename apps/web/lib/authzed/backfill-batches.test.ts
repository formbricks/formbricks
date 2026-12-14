import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  AUTHZED_ERROR_CODES,
  AUTHZED_TARGET_CHUNK_SIZE,
  apply,
  dependencies,
  emptyPage,
  emptySource,
  readRelationships,
  request,
  runAuthzedBackfill,
  source,
} from "./backfill-test-fixtures";

describe("chunking", () => {
  test("splits a large target list so no reconciler receives an unbounded query", async () => {
    const memberships = Array.from({ length: AUTHZED_TARGET_CHUNK_SIZE + 1 }, (_unused, index) => ({
      organizationId: "org-1",
      userId: `user-${index}`,
    }));
    vi.mocked(source.readOrganizationSource).mockResolvedValue({ ...emptySource, memberships });

    await runAuthzedBackfill(request(), dependencies);

    expect(apply.reconcileMemberships).toHaveBeenCalledTimes(2);
    expect(apply.reconcileMemberships.mock.calls[0][0].memberships).toHaveLength(AUTHZED_TARGET_CHUNK_SIZE);
    expect(apply.reconcileMemberships.mock.calls[1][0].memberships).toHaveLength(1);
  });

  test("never hands an empty target list to a reconciler", async () => {
    // The write facade rejects an empty batch as an invalid request.
    await runAuthzedBackfill(request(), dependencies);

    expect(apply.reconcileMemberships).not.toHaveBeenCalled();
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalled();
    expect(apply.reconcileApiKeys).not.toHaveBeenCalled();
  });

  test("passes every list a reconciler understands in one call", async () => {
    // Passing target lists together lets the reconciler coordinate them within its own snapshot
    // and transaction strategy.
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      apiKeyIds: ["key-1"],
      apiKeyWorkspaceGrants: [{ apiKeyId: "key-1", workspaceId: "ws-1" }],
      teamIds: ["team-1"],
      teamMemberships: [{ teamId: "team-1", userId: "user-1" }],
      workspaceIds: ["ws-1"],
      workspaceTeamGrants: [{ teamId: "team-1", workspaceId: "ws-1" }],
    });

    await runAuthzedBackfill(request(), dependencies);

    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledTimes(1);
    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledWith({
      teamIds: ["team-1"],
      teamMemberships: [{ teamId: "team-1", userId: "user-1" }],
      workspaceIds: ["ws-1"],
      workspaceTeamGrants: [{ teamId: "team-1", workspaceId: "ws-1" }],
    });
    expect(apply.reconcileApiKeys).toHaveBeenCalledTimes(1);
    expect(apply.reconcileApiKeys).toHaveBeenCalledWith({
      apiKeyIds: ["key-1"],
      apiKeyWorkspaceGrants: [{ apiKeyId: "key-1", workspaceId: "ws-1" }],
    });
  });

  test("passes an empty list through untouched rather than asserting a narrowed object type", async () => {
    // Chunking builds each call by narrowing a full target object, so lists with nothing in them arrive
    // as `[]`. Every reconciler treats that as a no-op, and it is what lets the chunker avoid a type
    // assertion that would silently keep compiling if a target field ever became required.
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      teamIds: ["team-1"],
    });

    await runAuthzedBackfill(request(), dependencies);

    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledWith({
      teamIds: ["team-1"],
      teamMemberships: [],
      workspaceIds: [],
      workspaceTeamGrants: [],
    });
  });

  test("bounds each list independently, so call count follows the longest list", async () => {
    const teamMemberships = Array.from({ length: AUTHZED_TARGET_CHUNK_SIZE + 1 }, (_unused, index) => ({
      teamId: "team-1",
      userId: `user-${index}`,
    }));
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      teamIds: ["team-1"],
      teamMemberships,
    });

    await runAuthzedBackfill(request(), dependencies);

    expect(apply.reconcileTeamWorkspace).toHaveBeenCalledTimes(2);
    // The short list is exhausted by the first call and must not be resent.
    expect(apply.reconcileTeamWorkspace.mock.calls[0][0]).toMatchObject({
      teamIds: ["team-1"],
      teamMemberships: teamMemberships.slice(0, AUTHZED_TARGET_CHUNK_SIZE),
    });
    // The short list is exhausted by the first call, so the second must not resend it.
    expect(apply.reconcileTeamWorkspace.mock.calls[1][0]).toMatchObject({
      teamIds: [],
      teamMemberships: teamMemberships.slice(AUTHZED_TARGET_CHUNK_SIZE),
    });
  });
});

describe("survey scope (ENG-3282)", () => {
  const surveyEdge = (surveyId: string, relation: string, objectType: string, objectId: string) => ({
    relation,
    resource: { objectId: surveyId, objectType: "survey" },
    subject: { objectId, objectType },
  });
  const expected = [
    surveyEdge("s-1", "workspace", "workspace", "ws-1"),
    surveyEdge("s-1", "shared_workspace", "workspace", "ws-1"),
  ];

  beforeEach(() => {
    vi.mocked(source.readSurveyIdPage).mockResolvedValueOnce(["s-1"]).mockResolvedValue([]);
    vi.mocked(source.readSurveySource).mockResolvedValue({
      expectedRelationships: expected,
      surveyIds: ["s-1"],
    });
  });

  test("reports a survey with no relationships as missing, and nothing else", async () => {
    const result = await runAuthzedBackfill(
      request({ mode: "dry_run", scope: { kind: "survey" } }),
      dependencies
    );

    expect(result.counters).toMatchObject({ missing: 1, mismatchedPermissions: 0, scanned: 1 });
    expect(result.status).toBe("drifted");
    expect(result.lastSurveyId).toBe("s-1");
    expect(apply.reconcileSurveys).not.toHaveBeenCalled();
  });

  test("reports a converged survey as reconciled", async () => {
    readRelationships.mockImplementation(({ filter }) =>
      Promise.resolve(
        filter.resourceType === "survey"
          ? { cursor: null, relationships: expected, snapshot: { token: "revision-1" } }
          : emptyPage
      )
    );

    const result = await runAuthzedBackfill(
      request({ mode: "dry_run", scope: { kind: "survey" } }),
      dependencies
    );

    expect(result.status).toBe("reconciled");
    expect(result.orphanScope).toBe("all");
  });

  test("hands each page to the survey reconciler when applying", async () => {
    const result = await runAuthzedBackfill(request({ scope: { kind: "survey" } }), dependencies);

    expect(apply.reconcileSurveys).toHaveBeenCalledWith(["s-1"]);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalled();
    expect(result.counters.reconciled).toBe(1);
  });

  test("resumes after the given survey id", async () => {
    await runAuthzedBackfill(
      request({ mode: "dry_run", scope: { afterSurveyId: "s-0", kind: "survey" } }),
      dependencies
    );

    expect(source.readSurveyIdPage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ afterSurveyId: "s-0" })
    );
  });

  test("sweeps only survey relationships for rows that are gone, and prunes them within budget", async () => {
    vi.mocked(source.readSurveyIdPage).mockReset().mockResolvedValue([]);
    readRelationships.mockImplementation(({ filter }) =>
      Promise.resolve(
        filter.resourceType === "survey" && filter.resourceId === undefined
          ? {
              cursor: null,
              relationships: [surveyEdge("s-gone", "workspace", "workspace", "ws-1")],
              snapshot: { token: "revision-1" },
            }
          : emptyPage
      )
    );
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) => Promise.resolve(refs));

    const result = await runAuthzedBackfill(
      request({ prune: true, scope: { kind: "survey" } }),
      dependencies
    );

    const sweptTypes = readRelationships.mock.calls
      .map(([query]) => query.filter)
      .filter((filter) => filter.resourceId === undefined)
      .map((filter) => filter.resourceType);
    // The closing freshness capture reads `organization`; the sweep itself reads nothing but surveys.
    expect(sweptTypes.slice(0, -1)).toEqual(["survey"]);
    expect(apply.reconcileSurveys).toHaveBeenCalledWith(["s-gone"]);
    expect(result.counters).toMatchObject({ orphaned: 1, pruned: 1 });
  });

  test("counts a failed survey reconcile against the run", async () => {
    apply.reconcileSurveys.mockResolvedValue({
      attempts: 3,
      code: AUTHZED_ERROR_CODES.UNAVAILABLE,
      retryable: true,
      status: "failed",
    });

    const result = await runAuthzedBackfill(request({ scope: { kind: "survey" } }), dependencies);

    expect(result.status).toBe("failed");
    expect(result.counters.failed).toBe(1);
  });
});
