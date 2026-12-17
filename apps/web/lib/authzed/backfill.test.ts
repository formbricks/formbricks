import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  apply,
  dependencies,
  emptyPage,
  emptySource,
  readFileSync,
  readRelationships,
  request,
  runAuthzedBackfill,
  source,
} from "./backfill-test-fixtures";

describe("dry-run inertness", () => {
  test("performs no reconciliation in dry-run mode", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      memberships: [{ organizationId: "org-1", userId: "user-1" }],
      teamIds: ["team-1"],
    });

    const result = await runAuthzedBackfill(request({ mode: "dry_run" }), dependencies);

    expect(apply.reconcileMemberships).not.toHaveBeenCalled();
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalled();
    expect(apply.reconcileApiKeys).not.toHaveBeenCalled();
    expect(result.mode).toBe("dry_run");
    expect(result.counters.reconciled).toBe(0);
    expect(result.counters.scanned).toBe(1);
  });

  test("never prunes in dry-run mode even when pruning is requested", async () => {
    vi.mocked(source.findMissingSourceRefs).mockResolvedValue([{ kind: "team", teamId: "ghost-team" }]);
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [
        {
          relation: "organization",
          resource: { objectId: "ghost-team", objectType: "team" },
          subject: { objectId: "org-1", objectType: "organization" },
        },
      ],
      snapshot: { token: "revision-1" },
    });

    const result = await runAuthzedBackfill(request({ mode: "dry_run", prune: true }), dependencies);

    expect(result.counters.orphaned).toBe(1);
    expect(result.counters.pruned).toBe(0);
    expect(apply.reconcileTeamWorkspace).not.toHaveBeenCalled();
  });

  test("cannot reach a mutation except through the injected capability", () => {
    // The structural guarantee behind dry-run inertness: the orchestrator has no import path to a
    // write. If this regresses, a dry run could mutate regardless of the mode flag — so the guarantee
    // is asserted against the source rather than inferred from a mock never being called.
    const moduleSource = readFileSync(new URL("./backfill.ts", import.meta.url), "utf8");

    // Type-only imports are erased at compile time and carry no capability, so only value imports of
    // the client facade and the reconcilers matter. An import clause contains no semicolon, so
    // `[^;]` safely spans a multi-line clause.
    const importsSomethingAtRuntime = (clause: string): boolean => {
      const trimmed = clause.trim();
      if (trimmed.startsWith("type ")) {
        return false;
      }
      const specifiers = /^\{([\s\S]*)\}$/.exec(trimmed);
      if (!specifiers) {
        return true; // default or namespace import
      }
      return specifiers[1]
        .split(",")
        .map((specifier) => specifier.trim())
        .filter(Boolean)
        .some((specifier) => !specifier.startsWith("type "));
    };

    const valueImports = [...moduleSource.matchAll(/^import\b([^;]*?)from "([^"]+)";/gm)]
      .filter(([, clause]) => importsSomethingAtRuntime(clause))
      .map(([, , path]) => path);

    // `getAuthzedClient` and every reconciler are reachable only through these modules, so verifying
    // none is imported at runtime is the whole guarantee.
    for (const mutationModule of [
      "./client",
      "./organization-membership",
      "./team-workspace",
      "./api-key",
      "./survey",
    ]) {
      expect(valueImports).not.toContain(mutationModule);
    }
  });
});

describe("idempotency", () => {
  test("a second run over unchanged state reports no drift and identical counters", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      memberships: [{ organizationId: "org-1", userId: "user-1" }],
    });
    // Converged state: SpiceDB holds the relationship the membership implies. Without this the run
    // rightly reports the record as unprojected — see the dry-run detection tests.
    const convergedPage = {
      cursor: null,
      relationships: [
        {
          relation: "owner",
          resource: { objectId: "org-1", objectType: "organization" },
          subject: { objectId: "user-1", objectType: "user" },
        },
      ],
      snapshot: { token: "revision-1" },
    };
    readRelationships.mockResolvedValue(convergedPage);

    const first = await runAuthzedBackfill(request(), dependencies);
    const second = await runAuthzedBackfill(request(), dependencies);

    expect(second).toEqual(first);
    expect(second.counters.orphaned).toBe(0);
    expect(second.status).toBe("reconciled");
  });
});

describe("detecting records SpiceDB is missing", () => {
  test("a dry run over an empty SpiceDB reports drift rather than a clean bill of health", async () => {
    // The whole reason this tool exists. Reporting "reconciled" here would let an operator satisfy the
    // documented pre-enforcement gate with a run that proved nothing.
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      apiKeyIds: ["key-1"],
      memberships: [{ organizationId: "org-1", userId: "user-1" }],
      teamIds: ["team-1"],
    });

    const result = await runAuthzedBackfill(request({ mode: "dry_run" }), dependencies);

    expect(result.counters.missing).toBe(3);
    expect(result.status).toBe("drifted");
  });

  test("reports nothing missing once every record is projected", async () => {
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      teamIds: ["team-1"],
    });
    readRelationships.mockResolvedValue({
      cursor: null,
      relationships: [
        {
          relation: "organization",
          resource: { objectId: "team-1", objectType: "team" },
          subject: { objectId: "org-1", objectType: "organization" },
        },
      ],
      snapshot: { token: "revision-1" },
    });

    const result = await runAuthzedBackfill(request({ mode: "dry_run" }), dependencies);

    expect(result.counters.missing).toBe(0);
    expect(result.status).toBe("reconciled");
  });

  test("checks the missing direction on a full sweep only when nothing will be written", async () => {
    vi.mocked(source.readOrganizationIdPage).mockResolvedValueOnce(["org-1"]).mockResolvedValue([]);
    vi.mocked(source.readOrganizationSource).mockResolvedValue({ ...emptySource, teamIds: ["team-1"] });

    const dryRun = await runAuthzedBackfill(
      request({ mode: "dry_run", scope: { kind: "all" } }),
      dependencies
    );
    // An applying sweep converges this direction by writing, so it skips the per-organization read.
    const applied = await runAuthzedBackfill(request({ scope: { kind: "all" } }), dependencies);

    expect(dryRun.counters.missing).toBe(1);
    expect(applied.counters.missing).toBe(0);
  });
});

describe("counting each finding once", () => {
  const ghostTeam = {
    relation: "organization",
    resource: { objectId: "ghost-team", objectType: "team" },
    subject: { objectId: "org-1", objectType: "organization" },
  };

  beforeEach(() => {
    vi.mocked(source.readOrganizationIdPage).mockResolvedValueOnce(["org-1"]).mockResolvedValue([]);
    vi.mocked(source.readOrganizationSource).mockResolvedValue({
      ...emptySource,
      teamIds: ["ghost-team"],
    });
    // The orphan is reachable two ways: from org-1's own team list, and from the `team` type sweep.
    readRelationships.mockImplementation(({ filter }) =>
      Promise.resolve(
        filter.resourceType === "team"
          ? { cursor: null, relationships: [ghostTeam], snapshot: { token: "revision-1" } }
          : emptyPage
      )
    );
    vi.mocked(source.findMissingSourceRefs).mockImplementation((refs) =>
      Promise.resolve(refs.filter((ref) => ref.kind === "team" && ref.teamId === "ghost-team"))
    );
  });

  test.each([
    ["the default run, which is a dry run over every organization", { kind: "all" } as const],
    ["a single organization", { kind: "organization", organizationId: "org-1" } as const],
  ])("counts one orphaned relationship once in %s", async (_label, scope) => {
    // A full scope observes per organization *and* sweeps globally. Only one of them may own the orphan
    // accounting, or every stale relationship is reported twice — and inflated counts both mislead an
    // operator and eat the prune budget twice over.
    const result = await runAuthzedBackfill(request({ mode: "dry_run", scope }), dependencies);

    expect(result.counters.orphaned).toBe(1);
  });

  test("still reports the missing direction on a full-scope dry run", async () => {
    // The whole reason the per-organization observation runs at all under a full scope.
    const result = await runAuthzedBackfill(
      request({ mode: "dry_run", scope: { kind: "all" } }),
      dependencies
    );

    expect(result.counters.missing).toBe(0);
    expect(result.status).toBe("drifted");
  });
});

describe("drift status covers unrepaired state", () => {
  test.each([
    [
      "a cross-organization source grant",
      () =>
        vi.mocked(source.readOrganizationSource).mockResolvedValue({
          ...emptySource,
          invalidWorkspaceTeamGrants: [{ teamId: "foreign-team", workspaceId: "ws-1" }],
        }),
    ],
    [
      "an unrecognized relationship",
      () =>
        readRelationships.mockResolvedValue({
          cursor: null,
          relationships: [
            {
              relation: "not_a_formbricks_relation",
              resource: { objectId: "org-1", objectType: "organization" },
              subject: { objectId: "someone", objectType: "user" },
            },
          ],
          snapshot: { token: "revision-1" },
        }),
    ],
  ])("does not report reconciled while %s remains", async (_label, arrange) => {
    // Both are deliberately left unrepaired — which is exactly why a clean exit must not be reachable
    // while they exist. This result is the gate for shadow evaluation and enforcement.
    arrange();

    const result = await runAuthzedBackfill(request(), dependencies);

    expect(result.status).toBe("drifted");
  });
});
