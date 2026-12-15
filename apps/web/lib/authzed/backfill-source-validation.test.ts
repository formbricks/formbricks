import {
  AUTHZED_TARGET_CHUNK_SIZE,
  ORGANIZATION_ID,
  type TAuthzedSourceRef,
  findMismatchedParentEdges,
  findMissingSourceRefs,
  getFeedbackDirectoryAssignmentObjectId,
  prisma,
} from "./__mocks__/backfill-source-fixtures";
import { describe, expect, test, vi } from "vitest";

describe("findMismatchedParentEdges", () => {
  test("reports a resource attached to an organization that does not own it", async () => {
    // The cross-tenant escalation an existence check cannot see: the workspace exists, so it is not an
    // orphan, but the edge names an organization whose owners and managers thereby gain access to it.
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([
      { id: "ws-1", organizationId: ORGANIZATION_ID },
    ] as never);

    await expect(
      findMismatchedParentEdges([
        { childId: "ws-1", childType: "workspace", organizationId: "other-org", relation: "organization" },
      ])
    ).resolves.toEqual([
      { childId: "ws-1", childType: "workspace", organizationId: "other-org", relation: "organization" },
    ]);
  });

  test("accepts an edge naming the true owner", async () => {
    vi.mocked(prisma.team.findMany).mockResolvedValue([
      { id: "team-1", organizationId: ORGANIZATION_ID },
    ] as never);

    await expect(
      findMismatchedParentEdges([
        { childId: "team-1", childType: "team", organizationId: ORGANIZATION_ID, relation: "organization" },
      ])
    ).resolves.toEqual([]);
  });

  test("leaves an edge whose resource has no row to the orphan path", async () => {
    // That is a different finding with a working repair, so reporting it here too would double-count it.
    await expect(
      findMismatchedParentEdges([
        { childId: "gone", childType: "api_key", organizationId: ORGANIZATION_ID, relation: "organization" },
      ])
    ).resolves.toEqual([]);
  });

  test("checks all three child types in one batch per type", async () => {
    await findMismatchedParentEdges([
      { childId: "team-1", childType: "team", organizationId: ORGANIZATION_ID, relation: "organization" },
      { childId: "ws-1", childType: "workspace", organizationId: ORGANIZATION_ID, relation: "organization" },
      { childId: "key-1", childType: "api_key", organizationId: ORGANIZATION_ID, relation: "organization" },
    ]);

    expect(prisma.team.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.workspace.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.apiKey.findMany).toHaveBeenCalledTimes(1);
  });

  test("fails closed on a lookup error rather than reporting no mismatch", async () => {
    vi.mocked(prisma.workspace.findMany).mockRejectedValue(new Error("connection reset"));

    await expect(
      findMismatchedParentEdges([
        { childId: "ws-1", childType: "workspace", organizationId: "other-org", relation: "organization" },
      ])
    ).rejects.toThrow("connection reset");
  });
});

describe("findMissingSourceRefs", () => {
  const allKinds: ReadonlyArray<TAuthzedSourceRef> = [
    { apiKeyId: "key-1", kind: "apiKey" },
    { apiKeyId: "key-1", kind: "apiKeyWorkspaceGrant", workspaceId: "ws-1" },
    { feedbackDirectoryId: "directory-1", kind: "feedbackDirectory" },
    {
      assignmentId: getFeedbackDirectoryAssignmentObjectId("directory-1", "ws-1"),
      feedbackDirectoryId: "directory-1",
      kind: "feedbackDirectoryAssignment",
    },
    { kind: "membership", organizationId: ORGANIZATION_ID, userId: "user-1" },
    { kind: "team", teamId: "team-1" },
    { kind: "teamMembership", teamId: "team-1", userId: "user-1" },
    { kind: "workspace", workspaceId: "ws-1" },
    { kind: "workspaceTeamGrant", teamId: "team-1", workspaceId: "ws-1" },
  ];

  test("reports nothing missing when every record is present", async () => {
    vi.mocked(prisma.apiKey.findMany).mockResolvedValue([{ id: "key-1" }] as never);
    vi.mocked(prisma.apiKeyWorkspace.findMany).mockResolvedValue([
      { apiKeyId: "key-1", workspaceId: "ws-1" },
    ] as never);
    vi.mocked(prisma.feedbackDirectory.findMany).mockResolvedValue([{ id: "directory-1" }] as never);
    vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([
      { feedbackDirectoryId: "directory-1", workspaceId: "ws-1" },
    ] as never);
    vi.mocked(prisma.membership.findMany).mockResolvedValue([
      { organizationId: ORGANIZATION_ID, userId: "user-1" },
    ] as never);
    vi.mocked(prisma.team.findMany).mockResolvedValue([{ id: "team-1" }] as never);
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([{ teamId: "team-1", userId: "user-1" }] as never);
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([{ id: "ws-1" }] as never);
    vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([
      { teamId: "team-1", workspaceId: "ws-1" },
    ] as never);

    await expect(findMissingSourceRefs(allKinds)).resolves.toEqual([]);
  });

  test("reports every kind of record that PostgreSQL does not hold", async () => {
    // Every query returns nothing, so every current source kind is missing.
    await expect(findMissingSourceRefs(allKinds)).resolves.toEqual(allKinds);
  });

  test("verifies hashed assignments from either observable edge without reversing the hash", async () => {
    const assignmentId = getFeedbackDirectoryAssignmentObjectId("directory-1", "ws-1");
    vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([
      { feedbackDirectoryId: "directory-1", workspaceId: "ws-1" },
    ] as never);

    await expect(
      findMissingSourceRefs([
        {
          assignmentId,
          feedbackDirectoryId: "directory-1",
          kind: "feedbackDirectoryAssignment",
        },
        { assignmentId, kind: "feedbackDirectoryAssignment", workspaceId: "ws-1" },
      ])
    ).resolves.toEqual([]);

    expect(prisma.feedbackDirectoryWorkspace.findMany).toHaveBeenCalledWith({
      where: {
        feedbackDirectory: { isArchived: false },
        OR: [{ feedbackDirectoryId: "directory-1" }, { workspaceId: "ws-1" }],
      },
      select: { feedbackDirectoryId: true, workspaceId: true },
    });
  });

  test("distinguishes a present record from an absent one of the same kind", async () => {
    vi.mocked(prisma.team.findMany).mockResolvedValue([{ id: "present-team" }] as never);

    await expect(
      findMissingSourceRefs([
        { kind: "team", teamId: "present-team" },
        { kind: "team", teamId: "absent-team" },
      ])
    ).resolves.toEqual([{ kind: "team", teamId: "absent-team" }]);
  });

  test("does not confuse composite keys across pair boundaries", async () => {
    // A naive concatenated key would match ("ab", "c") against ("a", "bc").
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([{ teamId: "ab", userId: "c" }] as never);

    await expect(
      findMissingSourceRefs([
        { kind: "teamMembership", teamId: "ab", userId: "c" },
        { kind: "teamMembership", teamId: "a", userId: "bc" },
      ])
    ).resolves.toEqual([{ kind: "teamMembership", teamId: "a", userId: "bc" }]);
  });

  test("skips the query for a kind that was not asked about", async () => {
    await findMissingSourceRefs([{ kind: "team", teamId: "team-1" }]);

    expect(prisma.team.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.membership.findMany).not.toHaveBeenCalled();
    expect(prisma.apiKey.findMany).not.toHaveBeenCalled();
  });

  test("chunks a large request so the query cannot approach the bind-parameter ceiling", async () => {
    // The composite-key kinds contribute two bind parameters per record, so an unchunked list would build
    // exactly the unbounded OR that the chunk size exists to prevent.
    const refs = Array.from({ length: AUTHZED_TARGET_CHUNK_SIZE + 1 }, (_unused, index) => ({
      kind: "teamMembership" as const,
      teamId: "team-1",
      userId: `user-${index}`,
    }));

    await findMissingSourceRefs(refs);

    expect(prisma.teamUser.findMany).toHaveBeenCalledTimes(2);
  });

  test("issues one batched query per kind rather than one per record", async () => {
    await findMissingSourceRefs([
      { kind: "team", teamId: "team-1" },
      { kind: "team", teamId: "team-2" },
      { kind: "team", teamId: "team-3" },
    ]);

    expect(prisma.team.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.team.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["team-1", "team-2", "team-3"] } },
      select: { id: true },
    });
  });

  test("fails closed: a query failure never presents records as absent", async () => {
    // This is the single most dangerous mistake available to this tooling. Treating a failed lookup as
    // "no source row" would classify live access as orphaned and, under pruning, revoke it at scale.
    vi.mocked(prisma.team.findMany).mockRejectedValue(new Error("connection pool exhausted"));

    await expect(findMissingSourceRefs([{ kind: "team", teamId: "team-1" }])).rejects.toThrow(
      "connection pool exhausted"
    );
  });

  test("returns nothing for an empty request without querying", async () => {
    await expect(findMissingSourceRefs([])).resolves.toEqual([]);

    expect(prisma.team.findMany).not.toHaveBeenCalled();
  });
});
