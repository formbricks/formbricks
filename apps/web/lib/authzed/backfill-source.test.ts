import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TAuthzedSourceRef } from "./backfill-diff";
import {
  findMismatchedParentEdges,
  findMissingSourceRefs,
  organizationExists,
  readOrganizationIdPage,
  readOrganizationSource,
  readSurveyIdPage,
  readSurveySource,
  readWorkspaceSource,
} from "./backfill-source";
import { AUTHZED_BACKFILL_ORGANIZATION_PAGE_SIZE, AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { getFeedbackDirectoryAssignmentObjectId } from "./feedback-directory-assignment-id";

vi.mock("node:crypto", async (importOriginal) => importOriginal());

vi.mock("@formbricks/database", () => ({
  prisma: {
    knowledgeGraph: { findMany: vi.fn() },
    apiKey: { findMany: vi.fn() },
    apiKeyWorkspace: { findMany: vi.fn() },
    brandKit: { findMany: vi.fn() },
    dashboard: { findMany: vi.fn() },
    dashboardPage: { findMany: vi.fn() },
    feedbackDirectory: { findMany: vi.fn() },
    feedbackDirectoryWorkspace: { findMany: vi.fn() },
    mcpGrantOrganization: { findMany: vi.fn() },
    mcpGrantWorkspace: { findMany: vi.fn() },
    membership: { findMany: vi.fn() },
    organization: { count: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    survey: { findMany: vi.fn() },
    team: { findMany: vi.fn() },
    teamDashboard: { findMany: vi.fn() },
    teamUser: { findMany: vi.fn() },
    workspace: { findMany: vi.fn(), findUnique: vi.fn() },
    workspaceTeam: { findMany: vi.fn() },
  },
}));

const ORGANIZATION_ID = "org-1";

const setEmptySource = (): void => {
  vi.mocked(prisma.knowledgeGraph.findMany).mockResolvedValue([]);
  vi.mocked(prisma.organization.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.membership.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.team.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.workspace.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.apiKey.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.feedbackDirectory.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.feedbackDirectoryWorkspace.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.teamUser.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.workspaceTeam.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.apiKeyWorkspace.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.survey.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.mcpGrantOrganization.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.mcpGrantWorkspace.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.brandKit.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.dashboard.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.dashboardPage.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.teamDashboard.findMany).mockResolvedValue([] as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  setEmptySource();
});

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

describe("brand kit sources (ADR-0068)", () => {
  test("an organization's expected graph holds its kits, their selected workspaces and the all-workspaces marker", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([
      { availability: "all", id: "kit-all", organizationId: ORGANIZATION_ID, workspaces: [] },
      {
        availability: "workspaces",
        id: "kit-some",
        organizationId: ORGANIZATION_ID,
        workspaces: [
          { workspace: { organizationId: ORGANIZATION_ID }, workspaceId: "ws-1" },
          { workspace: { organizationId: "org-foreign" }, workspaceId: "ws-foreign" },
        ],
      },
    ] as never);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.brandKit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: ORGANIZATION_ID } })
    );
    expect(source.brandKitIds).toEqual(["kit-all", "kit-some"]);
    const kit = (id: string, relation: string, objectType: string, objectId: string) => ({
      relation,
      resource: { objectId: id, objectType: "brand_kit" },
      subject: { objectId, objectType },
    });
    expect(
      source.expectedRelationships.filter(({ resource }) => resource.objectType === "brand_kit")
    ).toEqual([
      kit("kit-all", "organization", "organization", ORGANIZATION_ID),
      kit("kit-all", "all_workspaces", "brand_kit", "kit-all"),
      kit("kit-some", "organization", "organization", ORGANIZATION_ID),
      kit("kit-some", "workspace", "workspace", "ws-1"),
    ]);
  });
});

describe("dashboard sources (ADR-0060)", () => {
  const dashboardRow = (overrides: Record<string, unknown> = {}) => ({
    id: "dash-1",
    teamLimits: [
      { team: { organizationId: ORGANIZATION_ID }, teamId: "team-granted" },
      { team: { organizationId: ORGANIZATION_ID }, teamId: "team-ungranted" },
      { team: { organizationId: "org-foreign" }, teamId: "team-foreign" },
    ],
    workspace: { organizationId: ORGANIZATION_ID },
    workspaceId: "ws-1",
    ...overrides,
  });

  const edge = (resourceType: string, resourceId: string, relation: string, type: string, id: string) => ({
    relation,
    resource: { objectId: resourceId, objectType: resourceType },
    subject: { objectId: id, objectType: type },
  });

  beforeEach(() => {
    vi.mocked(prisma.dashboard.findMany).mockResolvedValue([dashboardRow()] as never);
    vi.mocked(prisma.dashboardPage.findMany).mockResolvedValue([
      {
        dashboard: { workspace: { organizationId: ORGANIZATION_ID } },
        dashboardId: "dash-1",
        id: "page-open",
        teamLimits: [],
      },
      {
        dashboard: { workspace: { organizationId: ORGANIZATION_ID } },
        dashboardId: "dash-1",
        id: "page-limited",
        teamLimits: [
          { team: { organizationId: ORGANIZATION_ID }, teamId: "team-granted" },
          { team: { organizationId: "org-foreign" }, teamId: "team-foreign" },
        ],
      },
    ] as never);
    // Only the granted team's selection survives: the ungranted one holds no `WorkspaceTeam`, and the
    // foreign team never counts. The grant read is asked for exactly the selected pairs.
    vi.mocked(prisma.workspaceTeam.findMany).mockImplementation((async (args: {
      where?: { OR?: unknown };
    }) => (args.where?.OR ? [{ teamId: "team-granted", workspaceId: "ws-1" }] : [])) as never);
  });

  test("an organization's expected graph holds its dashboards, pages and limited-team markers", async () => {
    vi.mocked(prisma.team.findMany).mockImplementation(((args: { where?: { dashboardLimited?: boolean } }) =>
      Promise.resolve(
        args.where?.dashboardLimited
          ? [{ id: "team-granted" }]
          : [
              { id: "team-granted", organizationId: ORGANIZATION_ID },
              { id: "team-open", organizationId: ORGANIZATION_ID },
            ]
      )) as never);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.dashboard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspace: { organizationId: ORGANIZATION_ID } } })
    );
    expect(prisma.dashboardPage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { dashboard: { workspace: { organizationId: ORGANIZATION_ID } } } })
    );
    expect(source.dashboardIds).toEqual(["dash-1"]);
    expect(source.dashboardPageIds).toEqual(["page-open", "page-limited"]);
    const dashboardEdges = source.expectedRelationships.filter(
      ({ resource }) => resource.objectType === "dashboard" || resource.objectType === "dashboard_page"
    );
    expect(dashboardEdges).toEqual([
      edge("dashboard", "dash-1", "workspace", "workspace", "ws-1"),
      edge("dashboard", "dash-1", "selected_by_team", "team", "team-granted"),
      edge("dashboard_page", "page-open", "dashboard", "dashboard", "dash-1"),
      edge("dashboard_page", "page-open", "open_on", "dashboard", "dash-1"),
      edge("dashboard_page", "page-limited", "dashboard", "dashboard", "dash-1"),
      edge("dashboard_page", "page-limited", "limited_team", "team", "team-granted"),
    ]);
    expect(source.expectedRelationships).toContainEqual(
      edge("team", "team-granted", "dashboard_limited", "team", "team-granted")
    );
    expect(source.expectedRelationships).not.toContainEqual(
      edge("team", "team-open", "dashboard_limited", "team", "team-open")
    );
  });

  test("a workspace's repair scope covers its dashboards and pages", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ organizationId: ORGANIZATION_ID } as never);

    const source = await readWorkspaceSource("ws-1");

    expect(prisma.dashboard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws-1" } })
    );
    expect(source.dashboardIds).toEqual(["dash-1"]);
    expect(source.dashboardPageIds).toEqual(["page-open", "page-limited"]);
    expect(source.expectedRelationships).toContainEqual(
      edge("dashboard", "dash-1", "selected_by_team", "team", "team-granted")
    );
    expect(source.expectedRelationships).not.toContainEqual(
      edge("dashboard", "dash-1", "selected_by_team", "team", "team-ungranted")
    );
  });

  test("reports a dashboard or page attached to a parent PostgreSQL contradicts", async () => {
    vi.mocked(prisma.dashboard.findMany).mockResolvedValue([{ id: "dash-1", workspaceId: "ws-1" }] as never);
    vi.mocked(prisma.dashboardPage.findMany).mockResolvedValue([
      { dashboardId: "dash-1", id: "page-1" },
    ] as never);

    const edges = [
      { childId: "dash-1", childType: "dashboard", relation: "workspace", workspaceId: "ws-1" },
      { childId: "dash-1", childType: "dashboard", relation: "workspace", workspaceId: "ws-foreign" },
      { childId: "page-1", childType: "dashboard_page", dashboardId: "dash-1", relation: "dashboard" },
      { childId: "page-1", childType: "dashboard_page", dashboardId: "dash-2", relation: "open_on" },
    ] as const;

    await expect(findMismatchedParentEdges(edges)).resolves.toEqual([edges[1], edges[3]]);
  });

  test("names dashboards and pages PostgreSQL no longer holds", async () => {
    vi.mocked(prisma.dashboard.findMany).mockResolvedValue([{ id: "dash-1" }] as never);
    vi.mocked(prisma.dashboardPage.findMany).mockResolvedValue([{ id: "page-1" }] as never);

    await expect(
      findMissingSourceRefs([
        { dashboardId: "dash-1", kind: "dashboard" },
        { dashboardId: "dash-gone", kind: "dashboard" },
        { kind: "dashboardPage", pageId: "page-1" },
        { kind: "dashboardPage", pageId: "page-gone" },
      ])
    ).resolves.toEqual([
      { dashboardId: "dash-gone", kind: "dashboard" },
      { kind: "dashboardPage", pageId: "page-gone" },
    ]);
  });

  // ADR-0068: a kit's organization edge names the organization that owns it, or it is reported.
  test("reports a brand kit attached to an organization that does not own it", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([
      { id: "kit-1", organizationId: ORGANIZATION_ID },
    ] as never);

    const edges = [
      { childId: "kit-1", childType: "brand_kit", organizationId: ORGANIZATION_ID, relation: "organization" },
      { childId: "kit-1", childType: "brand_kit", organizationId: "other-org", relation: "organization" },
    ] as const;

    await expect(findMismatchedParentEdges(edges)).resolves.toEqual([edges[1]]);
  });

  test("names brand kits PostgreSQL no longer holds", async () => {
    vi.mocked(prisma.brandKit.findMany).mockResolvedValue([{ id: "kit-1" }] as never);

    await expect(
      findMissingSourceRefs([
        { brandKitId: "kit-1", kind: "brandKit" },
        { brandKitId: "kit-gone", kind: "brandKit" },
      ])
    ).resolves.toEqual([{ brandKitId: "kit-gone", kind: "brandKit" }]);
  });
});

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

describe("survey sources (ENG-3282)", () => {
  const surveyRow = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    ownerId: "user-1",
    visibility: "restricted",
    visibilityVersion: 0,
    workspaceId: "ws-1",
    ...overrides,
  });

  test("pages survey ids by keyset", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: "s-2" }, { id: "s-3" }] as never);

    await expect(readSurveyIdPage({ afterSurveyId: "s-1", limit: 2 })).resolves.toEqual(["s-2", "s-3"]);
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { gt: "s-1" } },
      select: { id: true },
      orderBy: { id: "asc" },
      take: 2,
    });
  });

  test("derives the expected edges with the projector's own function, for rows that still exist", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([surveyRow("s-1")] as never);

    await expect(readSurveySource(["s-1", "s-gone"])).resolves.toEqual({
      expectedRelationships: [
        {
          relation: "workspace",
          resource: { objectId: "s-1", objectType: "survey" },
          subject: { objectId: "ws-1", objectType: "workspace" },
        },
        {
          relation: "owner",
          resource: { objectId: "s-1", objectType: "survey" },
          subject: { objectId: "user-1", objectType: "user" },
        },
        {
          relation: "private_owner",
          resource: { objectId: "s-1", objectType: "survey" },
          subject: { objectId: "user-1", objectType: "user" },
        },
      ],
      surveyIds: ["s-1"],
    });
  });

  test("includes a workspace's surveys in its repair scope", async () => {
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ organizationId: ORGANIZATION_ID } as never);
    vi.mocked(prisma.survey.findMany).mockResolvedValue([
      surveyRow("s-1", { visibility: "workspace" }),
    ] as never);

    const source = await readWorkspaceSource("ws-1");

    expect(source.surveyIds).toEqual(["s-1"]);
    expect(source.expectedRelationships).toEqual(
      expect.arrayContaining([expect.objectContaining({ relation: "shared_workspace" })])
    );
  });

  test("reports a survey edge that names a workspace other than the survey's own", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: "s-1", workspaceId: "ws-1" }] as never);

    await expect(
      findMismatchedParentEdges([
        { childId: "s-1", childType: "survey", relation: "workspace", workspaceId: "ws-1" },
        { childId: "s-1", childType: "survey", relation: "shared_workspace", workspaceId: "ws-foreign" },
      ])
    ).resolves.toEqual([
      { childId: "s-1", childType: "survey", relation: "shared_workspace", workspaceId: "ws-foreign" },
    ]);
  });

  test("names a survey with no row as missing", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: "s-1" }] as never);

    await expect(
      findMissingSourceRefs([
        { kind: "survey", surveyId: "s-1" },
        { kind: "survey", surveyId: "s-gone" },
      ])
    ).resolves.toEqual([{ kind: "survey", surveyId: "s-gone" }]);
  });
});

describe("MCP grant selections (ENG-7153)", () => {
  test("an organization's expected graph holds its grant selections, and only those of the matching mode", async () => {
    vi.mocked(prisma.mcpGrantOrganization.findMany).mockResolvedValue([{ grantId: "grant-org" }] as never);
    vi.mocked(prisma.mcpGrantWorkspace.findMany).mockResolvedValue([
      { grantId: "grant-ws", workspaceId: "ws-1" },
    ] as never);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.mcpGrantOrganization.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORGANIZATION_ID, grant: { access: "organizations" } },
      })
    );
    expect(prisma.mcpGrantWorkspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace: { organizationId: ORGANIZATION_ID }, grant: { access: "workspaces" } },
      })
    );
    expect(source.mcpGrantSelections).toEqual([
      { grantId: "grant-org", resourceId: ORGANIZATION_ID, resourceType: "organization" },
      { grantId: "grant-ws", resourceId: "ws-1", resourceType: "workspace" },
    ]);
    expect(source.expectedRelationships).toEqual(
      expect.arrayContaining([
        {
          relation: "mcp_grant",
          resource: { objectId: ORGANIZATION_ID, objectType: "organization" },
          subject: { objectId: "grant-org", objectType: "mcp_grant" },
        },
        {
          relation: "mcp_grant",
          resource: { objectId: "ws-1", objectType: "workspace" },
          subject: { objectId: "grant-ws", objectType: "mcp_grant" },
        },
      ])
    );
  });

  test("a selection row whose grant no longer selects that kind is missing", async () => {
    vi.mocked(prisma.mcpGrantWorkspace.findMany).mockResolvedValue([] as never);

    const missing = await findMissingSourceRefs([
      { grantId: "grant-1", kind: "mcpGrantSelection", resourceId: "ws-1", resourceType: "workspace" },
    ]);

    expect(prisma.mcpGrantWorkspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { grant: { access: "workspaces" }, OR: [{ grantId: "grant-1", workspaceId: "ws-1" }] },
      })
    );
    expect(missing).toHaveLength(1);
  });
});
