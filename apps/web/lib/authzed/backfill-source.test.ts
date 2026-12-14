import {
  AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE,
  ORGANIZATION_ID,
  getFeedbackDirectoryAssignmentObjectId,
  organizationExists,
  prisma,
  readOrganizationIdPage,
  readOrganizationSource,
  readWorkspaceSource,
} from "./__mocks__/backfill-source-fixtures";
import { describe, expect, test, vi } from "vitest";

describe("readOrganizationIdPage", () => {
  test("reads the first page without a cursor, ordered so the sweep is stable", async () => {
    vi.mocked(prisma.organization.findMany).mockResolvedValue([{ id: "org-1" }, { id: "org-2" }] as never);

    await expect(readOrganizationIdPage()).resolves.toEqual(["org-1", "org-2"]);
    expect(prisma.organization.findMany).toHaveBeenCalledWith({
      where: undefined,
      select: { id: true },
      orderBy: { id: "asc" },
      take: AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE,
    });
  });

  test("resumes strictly after the supplied cursor so no organization is repeated or skipped", async () => {
    vi.mocked(prisma.organization.findMany).mockResolvedValue([{ id: "org-3" }] as never);

    await readOrganizationIdPage({ afterOrganizationId: "org-2", limit: 10 });

    expect(prisma.organization.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 10, where: { id: { gt: "org-2" } } })
    );
  });

  test("propagates a read failure rather than reporting an empty page", async () => {
    vi.mocked(prisma.organization.findMany).mockRejectedValue(new Error("connection reset"));

    await expect(readOrganizationIdPage()).rejects.toThrow("connection reset");
  });
});

describe("organizationExists", () => {
  test.each([
    [1, true],
    [0, false],
  ])("reports %i matching rows as %s", async (count, expected) => {
    vi.mocked(prisma.organization.count).mockResolvedValue(count);

    await expect(organizationExists(ORGANIZATION_ID)).resolves.toBe(expected);
  });
});

describe("readOrganizationSource", () => {
  test("scopes every query to the organization and reads only authorization-bearing columns", async () => {
    await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { role: true, userId: true },
        where: { organizationId: ORGANIZATION_ID, user: { isActive: true } },
      })
    );
    expect(prisma.teamUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { team: { organizationId: ORGANIZATION_ID }, user: { isActive: true } },
      })
    );
    expect(prisma.apiKeyWorkspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { apiKey: { organizationId: ORGANIZATION_ID } } })
    );

    // The README commits to never reading key material or usage metadata.
    const allQueries = JSON.stringify([
      vi.mocked(prisma.apiKey.findMany).mock.calls,
      vi.mocked(prisma.apiKeyWorkspace.findMany).mock.calls,
    ]);
    for (const forbidden of ["hashedKey", "lookupHash", "lastUsedAt", "createdBy"]) {
      expect(allQueries).not.toContain(forbidden);
    }
  });

  test("collects every target kind owned by the organization", async () => {
    vi.mocked(prisma.membership.findMany).mockResolvedValue([{ role: "owner", userId: "user-1" }] as never);
    vi.mocked(prisma.team.findMany).mockResolvedValue([
      { id: "team-1", organizationId: ORGANIZATION_ID },
    ] as never);
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([
      { id: "ws-1", organizationId: ORGANIZATION_ID },
    ] as never);
    vi.mocked(prisma.apiKey.findMany).mockResolvedValue([
      {
        id: "key-1",
        organizationAccess: { accessControl: { read: true, write: true } },
        organizationId: ORGANIZATION_ID,
      },
    ] as never);
    vi.mocked(prisma.teamUser.findMany).mockResolvedValue([
      { role: "admin", teamId: "team-1", userId: "user-1" },
    ] as never);
    vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([
      {
        permission: "read",
        team: { organizationId: ORGANIZATION_ID },
        teamId: "team-1",
        workspaceId: "ws-1",
      },
    ] as never);
    vi.mocked(prisma.apiKeyWorkspace.findMany).mockResolvedValue([
      {
        apiKeyId: "key-1",
        permission: "read",
        workspace: { organizationId: ORGANIZATION_ID },
        workspaceId: "ws-1",
      },
    ] as never);

    await expect(readOrganizationSource(ORGANIZATION_ID)).resolves.toEqual({
      knowledgeGraphIds: [],
      knowledgeGraphOrganizationIds: [],
      apiKeyIds: ["key-1"],
      apiKeyWorkspaceGrants: [{ apiKeyId: "key-1", workspaceId: "ws-1" }],
      brandKitIds: [],
      dashboardIds: [],
      dashboardPageIds: [],
      expectedRelationships: expect.arrayContaining([
        expect.objectContaining({ relation: "owner" }),
        expect.objectContaining({ relation: "admin" }),
        expect.objectContaining({ relation: "reader_team" }),
        expect.objectContaining({ relation: "reader" }),
        expect.objectContaining({ relation: "api_key_reader" }),
        expect.objectContaining({ relation: "api_key_writer" }),
      ]),
      feedbackDirectoryAssignments: [],
      feedbackDirectoryIds: [],
      invalidApiKeyWorkspaceGrants: [],
      invalidFeedbackDirectoryAssignments: [],
      invalidWorkspaceTeamGrants: [],
      mcpGrantSelections: [],
      memberships: [{ organizationId: ORGANIZATION_ID, userId: "user-1" }],
      teamIds: ["team-1"],
      teamMemberships: [{ teamId: "team-1", userId: "user-1" }],
      workspaceIds: ["ws-1"],
      workspaceTeamGrants: [{ teamId: "team-1", workspaceId: "ws-1" }],
    });
  });

  test("separates a cross-organization workspace-team grant instead of projecting it", async () => {
    vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([
      {
        permission: "read",
        team: { organizationId: ORGANIZATION_ID },
        teamId: "own-team",
        workspaceId: "ws-1",
      },
      { team: { organizationId: "other-org" }, teamId: "foreign-team", workspaceId: "ws-1" },
    ] as never);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    // The foreign grant breaks the closed-unit invariant, so it is reported and then left alone —
    // neither projected nor pruned.
    expect(source.workspaceTeamGrants).toEqual([{ teamId: "own-team", workspaceId: "ws-1" }]);
    expect(source.invalidWorkspaceTeamGrants).toEqual([{ teamId: "foreign-team", workspaceId: "ws-1" }]);
  });

  test("separates a cross-organization API-key workspace grant instead of projecting it", async () => {
    // Keyed off the key's organization, so a grant can name a workspace another organization owns. That
    // workspace is outside this unit's observation, so projecting the grant would leave the unit
    // reporting a missing record forever — it can never be seen and so never converges.
    vi.mocked(prisma.apiKeyWorkspace.findMany).mockResolvedValue([
      {
        apiKeyId: "key-1",
        permission: "read",
        workspace: { organizationId: ORGANIZATION_ID },
        workspaceId: "own-ws",
      },
      { apiKeyId: "key-1", workspace: { organizationId: "other-org" }, workspaceId: "foreign-ws" },
    ] as never);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(source.apiKeyWorkspaceGrants).toEqual([{ apiKeyId: "key-1", workspaceId: "own-ws" }]);
    expect(source.invalidApiKeyWorkspaceGrants).toEqual([{ apiKeyId: "key-1", workspaceId: "foreign-ws" }]);
  });

  test("enumerates active feedback datasets and all three exact assignment edges", async () => {
    vi.mocked(prisma.feedbackDirectory.findMany).mockResolvedValue([
      {
        id: "directory-active",
        isArchived: false,
        organizationId: ORGANIZATION_ID,
        workspaces: [
          { workspace: { organizationId: ORGANIZATION_ID }, workspaceId: "workspace-1" },
          { workspace: { organizationId: "other-org" }, workspaceId: "workspace-cross-org" },
        ],
      },
      {
        id: "directory-archived",
        isArchived: true,
        organizationId: ORGANIZATION_ID,
        workspaces: [{ workspace: { organizationId: ORGANIZATION_ID }, workspaceId: "workspace-2" }],
      },
    ] as never);

    const source = await readOrganizationSource(ORGANIZATION_ID);
    const assignmentId = getFeedbackDirectoryAssignmentObjectId("directory-active", "workspace-1");

    expect(source.feedbackDirectoryIds).toEqual(["directory-active", "directory-archived"]);
    expect(source.feedbackDirectoryAssignments).toEqual([
      { feedbackDirectoryId: "directory-active", workspaceId: "workspace-1" },
      { feedbackDirectoryId: "directory-archived", workspaceId: "workspace-2" },
    ]);
    expect(source.invalidFeedbackDirectoryAssignments).toEqual([
      { feedbackDirectoryId: "directory-active", workspaceId: "workspace-cross-org" },
    ]);
    expect(source.expectedRelationships).toEqual(
      expect.arrayContaining([
        {
          relation: "assignment",
          resource: { objectId: "directory-active", objectType: "feedback_directory" },
          subject: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
        },
        {
          relation: "directory",
          resource: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
          subject: { objectId: "directory-active", objectType: "feedback_directory" },
        },
        {
          relation: "workspace",
          resource: { objectId: assignmentId, objectType: "feedback_directory_assignment" },
          subject: { objectId: "workspace-1", objectType: "workspace" },
        },
      ])
    );
    expect(
      source.expectedRelationships.some(
        ({ resource }) =>
          resource.objectType === "feedback_directory_assignment" &&
          resource.objectId === getFeedbackDirectoryAssignmentObjectId("directory-archived", "workspace-2")
      )
    ).toBe(false);
  });

  test("reads a workspace's owning organization so a failure can be attributed to a tenant", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      organizationId: ORGANIZATION_ID,
    } as never);
    vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([
      {
        permission: "read",
        team: { organizationId: ORGANIZATION_ID },
        teamId: "team-1",
        workspaceId: "ws-1",
      },
    ] as never);

    await expect(readWorkspaceSource("ws-1")).resolves.toEqual({
      apiKeyWorkspaceGrants: [],
      dashboardIds: [],
      dashboardPageIds: [],
      expectedRelationships: expect.arrayContaining([
        expect.objectContaining({ relation: "organization" }),
        expect.objectContaining({ relation: "reader_team" }),
      ]),
      feedbackDirectoryAssignments: [],
      invalidApiKeyWorkspaceGrants: [],
      invalidFeedbackDirectoryAssignments: [],
      invalidWorkspaceTeamGrants: [],
      mcpGrantSelections: [],
      organizationId: ORGANIZATION_ID,
      surveyIds: [],
      workspaceExists: true,
      workspaceTeamGrants: [{ teamId: "team-1", workspaceId: "ws-1" }],
    });
  });

  test("partitions a workspace grant whose principal belongs to another organization", async () => {
    // The join tables have independent foreign keys and no same-organization constraint, so a
    // cross-tenant row is representable — and `--workspace-id` must refuse to project it, exactly as
    // `--organization-id` does.
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({
      organizationId: ORGANIZATION_ID,
    } as never);
    vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([
      {
        permission: "read",
        team: { organizationId: ORGANIZATION_ID },
        teamId: "own-team",
        workspaceId: "ws-1",
      },
      { team: { organizationId: "other-org" }, teamId: "foreign-team", workspaceId: "ws-1" },
    ] as never);
    vi.mocked(prisma.apiKeyWorkspace.findMany).mockResolvedValue([
      { apiKey: { organizationId: "other-org" }, apiKeyId: "foreign-key", workspaceId: "ws-1" },
    ] as never);

    const source = await readWorkspaceSource("ws-1");

    expect(source.workspaceTeamGrants).toEqual([{ teamId: "own-team", workspaceId: "ws-1" }]);
    expect(source.invalidWorkspaceTeamGrants).toEqual([{ teamId: "foreign-team", workspaceId: "ws-1" }]);
    expect(source.apiKeyWorkspaceGrants).toEqual([]);
    expect(source.invalidApiKeyWorkspaceGrants).toEqual([{ apiKeyId: "foreign-key", workspaceId: "ws-1" }]);
  });

  test("includes only active same-organization feedback dataset assignments in workspace repair", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ organizationId: ORGANIZATION_ID } as never);
    vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([
      {
        feedbackDirectory: { isArchived: false, organizationId: ORGANIZATION_ID },
        feedbackDirectoryId: "directory-active",
        workspaceId: "ws-1",
      },
      {
        feedbackDirectory: { isArchived: true, organizationId: ORGANIZATION_ID },
        feedbackDirectoryId: "directory-archived",
        workspaceId: "ws-1",
      },
      {
        feedbackDirectory: { isArchived: false, organizationId: "other-org" },
        feedbackDirectoryId: "directory-cross-org",
        workspaceId: "ws-1",
      },
    ] as never);

    const source = await readWorkspaceSource("ws-1");

    expect(source.feedbackDirectoryAssignments).toEqual([
      { feedbackDirectoryId: "directory-active", workspaceId: "ws-1" },
      { feedbackDirectoryId: "directory-archived", workspaceId: "ws-1" },
    ]);
    expect(source.invalidFeedbackDirectoryAssignments).toEqual([
      { feedbackDirectoryId: "directory-cross-org", workspaceId: "ws-1" },
    ]);
    expect(
      source.expectedRelationships.filter(({ resource }) => resource.objectType.startsWith("feedback"))
    ).toHaveLength(3);
  });

  test("reports a workspace with no row as absent rather than failing", async () => {
    // The case most worth repairing: the row is gone and its relationships are what should be removed.
    // Its grants are still read, because those rows can outlive the workspace.
    const source = await readWorkspaceSource("ghost-ws");

    expect(source.workspaceExists).toBe(false);
    expect(source.organizationId).toBeNull();
  });

  test("returns empty target lists for an organization with no records", async () => {
    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(source).toEqual({
      knowledgeGraphIds: [],
      knowledgeGraphOrganizationIds: [],
      apiKeyIds: [],
      apiKeyWorkspaceGrants: [],
      brandKitIds: [],
      dashboardIds: [],
      dashboardPageIds: [],
      expectedRelationships: [],
      feedbackDirectoryAssignments: [],
      feedbackDirectoryIds: [],
      invalidApiKeyWorkspaceGrants: [],
      invalidFeedbackDirectoryAssignments: [],
      invalidWorkspaceTeamGrants: [],
      mcpGrantSelections: [],
      memberships: [],
      teamIds: [],
      teamMemberships: [],
      workspaceIds: [],
      workspaceTeamGrants: [],
    });
  });

  test("propagates a failure from any single query", async () => {
    vi.mocked(prisma.teamUser.findMany).mockRejectedValue(new Error("statement timeout"));

    await expect(readOrganizationSource(ORGANIZATION_ID)).rejects.toThrow("statement timeout");
  });
});
