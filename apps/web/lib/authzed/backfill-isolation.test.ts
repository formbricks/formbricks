import { describe, expect, test, vi } from "vitest";
import {
  AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY,
  AUTHZED_ERROR_CODES,
  PROJECTED,
  apply,
  dependencies,
  emptySource,
  readRelationships,
  request,
  runAuthzedBackfill,
  source,
} from "./backfill-test-fixtures";

describe("per-unit failure isolation", () => {
  test("continues the sweep when one organization fails and reports it", async () => {
    vi.mocked(source.readOrganizationIdPage)
      .mockResolvedValueOnce(["org-1", "org-2", "org-3"])
      .mockResolvedValueOnce([]);
    vi.mocked(source.readOrganizationSource)
      .mockResolvedValueOnce({ ...emptySource, teamIds: ["team-1"] })
      .mockRejectedValueOnce(new Error("statement timeout"))
      .mockResolvedValueOnce({ ...emptySource, teamIds: ["team-3"] });

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.counters.scanned).toBe(3);
    expect(result.counters.reconciled).toBe(2);
    expect(result.counters.failed).toBe(1);
    expect(result.failures).toEqual([
      { attempts: 1, code: "authzed_internal", organizationId: "org-2", retryable: false },
    ]);
    expect(result.status).toBe("failed");
  });

  test("reports a reconciler failure against its organization without aborting", async () => {
    vi.mocked(source.readOrganizationIdPage)
      .mockResolvedValueOnce(["org-1", "org-2"])
      .mockResolvedValueOnce([]);
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      teamIds: ["team-1"],
    });
    apply.reconcileTeamWorkspace
      .mockResolvedValueOnce({
        attempts: 3,
        code: AUTHZED_ERROR_CODES.UNAVAILABLE,
        retryable: true,
        status: "failed",
      })
      .mockResolvedValue(PROJECTED);

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.counters.failed).toBe(1);
    expect(result.counters.reconciled).toBe(1);
    expect(result.failures[0]).toEqual({
      attempts: 3,
      code: AUTHZED_ERROR_CODES.UNAVAILABLE,
      organizationId: "org-1",
      retryable: true,
    });
  });

  test("counts a disabled projection as a failure rather than a success", async () => {
    // Otherwise a run against an instance with AuthZed switched off would report every organization as
    // reconciled and exit clean.
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      teamIds: ["team-1"],
    });
    apply.reconcileTeamWorkspace.mockResolvedValue({ status: "disabled" });

    const result = await runAuthzedBackfill(request(), dependencies);

    expect(result.counters.failed).toBe(1);
    expect(result.counters.reconciled).toBe(0);
    expect(result.failures[0]).toMatchObject({ code: AUTHZED_ERROR_CODES.DISABLED });
    expect(result.status).toBe("failed");
  });

  test("resumes from the last organization it reached", async () => {
    vi.mocked(source.readOrganizationIdPage)
      .mockResolvedValueOnce(["org-1", "org-2"])
      .mockResolvedValueOnce([]);

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.lastOrganizationId).toBe("org-2");
    expect(source.readOrganizationIdPage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ afterOrganizationId: "org-2" })
    );
  });

  test("processes a page's organizations a bounded number at a time", async () => {
    const organizationIds = Array.from({ length: 20 }, (_, index) => `org-${String(index).padStart(2, "0")}`);
    vi.mocked(source.readOrganizationIdPage).mockResolvedValueOnce(organizationIds).mockResolvedValueOnce([]);
    let inFlight = 0;
    let peak = 0;
    vi.mocked(source.readOrganizationSource).mockImplementation(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight--;

      return emptySource;
    });

    const result = await runAuthzedBackfill(
      request({ mode: "dry_run", scope: { kind: "all" } }),
      dependencies
    );

    expect(peak).toBe(AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY);
    expect(result.counters.scanned).toBe(organizationIds.length);
    expect(result.lastOrganizationId).toBe(organizationIds.at(-1));
  });

  test("reports the first hundred failures in organization order however the calls finish", async () => {
    // Past the 100-entry reporting cap, so the merge decides which failures are reported, not only their order.
    // Split like production pages, so the cap also has to hold across a page boundary.
    const organizationIds = Array.from(
      { length: 105 },
      (_, index) => `org-${String(index).padStart(3, "0")}`
    );
    vi.mocked(source.readOrganizationIdPage)
      .mockResolvedValueOnce(organizationIds.slice(0, 100))
      .mockResolvedValueOnce(organizationIds.slice(100))
      .mockResolvedValueOnce([]);
    vi.mocked(source.readOrganizationSource).mockImplementation(async (organizationId) => {
      // Among calls started together, a lower ID fails later, so completion order inverts ID order.
      const slot = organizationIds.indexOf(organizationId) % AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY;
      await new Promise((resolve) => setTimeout(resolve, AUTHZED_BACKFILL_ORGANIZATION_CONCURRENCY - slot));
      throw new Error("statement timeout");
    });

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.counters.failed).toBe(organizationIds.length);
    expect(result.failures.map(({ organizationId }) => organizationId)).toEqual(
      organizationIds.slice(0, 100)
    );
  });

  test("keeps the resume cursor on the last finished page when the next page cannot be read", async () => {
    vi.mocked(source.readOrganizationIdPage)
      .mockResolvedValueOnce(["org-1", "org-2"])
      .mockRejectedValueOnce(new Error("connection reset"));

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.lastOrganizationId).toBe("org-2");
    expect(result.truncated).toBe(true);
    expect(result.counters).toMatchObject({ failed: 1, reconciled: 2, scanned: 2 });
  });

  test("records an apply capability that throws against its organization and finishes the sweep", async () => {
    vi.mocked(source.readOrganizationIdPage)
      .mockResolvedValueOnce(["org-1", "org-2"])
      .mockResolvedValueOnce([]);
    vi.mocked(source.readOrganizationSource).mockImplementation((organizationId) =>
      Promise.resolve({
        ...emptySource,
        teamIds: [`team-of-${organizationId}`],
      })
    );
    apply.reconcileTeamWorkspace.mockImplementation(({ teamIds }: { teamIds: string[] }) => {
      if (teamIds.includes("team-of-org-1")) {
        return Promise.reject(new Error("socket hang up"));
      }
      return Promise.resolve(PROJECTED);
    });

    const result = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(result.status).toBe("failed");
    expect(result.counters).toMatchObject({ failed: 1, reconciled: 1, scanned: 2 });
    expect(result.failures).toEqual([
      { attempts: 1, code: "authzed_internal", organizationId: "org-1", retryable: false },
    ]);
    expect(result.lastOrganizationId).toBe("org-2");
  });

  test("rejects a scope naming an organization that does not exist", async () => {
    vi.mocked(source.organizationExists).mockResolvedValue(false);

    await expect(runAuthzedBackfill(request(), dependencies)).rejects.toThrow(AUTHZED_ERROR_CODES.NOT_FOUND);
    expect(apply.reconcileMemberships).not.toHaveBeenCalled();
  });
});

describe("detecting a cross-tenant parent edge", () => {
  const foreignParent = {
    relation: "organization",
    resource: { objectId: "ws-1", objectType: "workspace" },
    subject: { objectId: "other-org", objectType: "organization" },
  };

  test("reports a parent edge PostgreSQL contradicts and never prunes it", async () => {
    // `organization` is a relation, so an extra parent edge is additive: every owner and manager of the
    // named organization gains access through `organization->manage`. Nothing in PostgreSQL shows it, and
    // an existence check cannot see it, because the workspace really does exist.
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [foreignParent],
      snapshot: { token: "revision-1" },
    });
    vi.mocked(source.findMismatchedParentEdges).mockResolvedValue([
      { childId: "ws-1", childType: "workspace", organizationId: "other-org", relation: "organization" },
    ]);

    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    expect(result.counters.mismatchedParents).toBe(1);
    expect(result.mismatchedParents).toEqual([
      { childId: "ws-1", childType: "workspace", organizationId: "other-org", relation: "organization" },
    ]);
    // Removing it would mean deleting a relation the workspace legitimately needs one of, so it is left
    // for a human — but it must force a non-clean status.
    expect(result.status).toBe("drifted");
    expect(result.counters.pruned).toBe(0);
  });
});

describe("detecting mismatched permission relations", () => {
  test("reports a stale higher workspace grant even though the source pair is present", async () => {
    const expectedRelationship = {
      relation: "reader_team",
      resource: { objectId: "ws-1", objectType: "workspace" },
      subject: { objectId: "team-1", objectType: "team", relation: "member" },
    };
    const observedRelationship = { ...expectedRelationship, relation: "manager_team" };
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      expectedRelationships: [expectedRelationship],
      workspaceIds: ["ws-1"],
      workspaceTeamGrants: [{ teamId: "team-1", workspaceId: "ws-1" }],
    });
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [observedRelationship],
      snapshot: { token: "revision-1" },
    });

    const result = await runAuthzedBackfill(request({ mode: "dry_run" }), dependencies);

    expect(result.counters.mismatchedPermissions).toBe(1);
    expect(result.mismatchedPermissions).toEqual([
      {
        expectedRelations: ["reader_team"],
        observedRelations: ["manager_team"],
        source: { kind: "workspaceTeamGrant", teamId: "team-1", workspaceId: "ws-1" },
      },
    ]);
    expect(result.status).toBe("drifted");
  });
});

describe("brand kits (ADR-0068)", () => {
  test("reconciles and observes the organization's kits", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({ ...emptySource, brandKitIds: ["kit-1"] });

    const result = await runAuthzedBackfill(request(), dependencies);

    expect(result.status).toBe("reconciled");
    expect(apply.reconcileBrandKits).toHaveBeenCalledWith({ brandKitIds: ["kit-1"] });
    expect(readRelationships.mock.calls.map(([query]) => query.filter)).toContainEqual({
      resourceId: "kit-1",
      resourceType: "brand_kit",
    });
  });

  test("a dry run reports a kit the graph does not hold yet as missing", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({ ...emptySource, brandKitIds: ["kit-1"] });

    const result = await runAuthzedBackfill(request({ mode: "dry_run" }), dependencies);

    expect(result.counters.missing).toBe(1);
    expect(apply.reconcileBrandKits).not.toHaveBeenCalled();
  });

  test("feeds an orphaned kit to the kit reconciler when pruning", async () => {
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [
        {
          relation: "organization",
          resource: { objectId: "ghost-kit", objectType: "brand_kit" },
          subject: { objectId: "org-1", objectType: "organization" },
        },
      ],
      snapshot: { token: "revision-1" },
    });
    vi.mocked(source.findMissingSourceRefs).mockResolvedValue([
      { brandKitId: "ghost-kit", kind: "brandKit" },
    ]);

    const result = await runAuthzedBackfill(request({ prune: true }), dependencies);

    expect(result.counters.pruned).toBe(1);
    expect(apply.reconcileBrandKits).toHaveBeenCalledWith({ brandKitIds: ["ghost-kit"] });
  });
});
